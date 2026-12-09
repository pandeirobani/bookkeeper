import * as path from "node:path";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecrAssets from "aws-cdk-lib/aws-ecr-assets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as cdk from "aws-cdk-lib/core";
import type { Construct } from "constructs";

/** リポジトリのルート（本番用の Dockerfile がある場所） */
const REPO_ROOT = path.join(import.meta.dirname, "..", "..");

/** 組織の SCP（deny-costly-resources）で許可しているインスタンスの種類 */
export const ALLOWED_INSTANCE_TYPES = ["t4g.nano", "t4g.micro", "t4g.small"];

/** コンテナを動かす EC2 の種類。nano（メモリ 0.5GB）では Docker と Python に足りない恐れがある */
const INSTANCE_TYPE = "t4g.micro";

/** コンテナのポート。EC2 の中の 127.0.0.1 にだけ出し、SSM のポートフォワーディングで開く */
const APP_PORT = 8000;

/**
 * ログインの設定を置く SSM パラメータストアの場所（backend/app/auth.py、docs/auth.md）。
 * 値は CDK では作らない。CloudFormation は SecureString を作れず、秘密の値をテンプレートに
 * 残さないため、人が CLI で作る（docs/aws.md）
 */
export const AUTH_PARAMETER_PREFIX = "/bookkeeper/auth";

/** パラメータの名前と、コンテナに渡す環境変数の名前 */
export const AUTH_PARAMETERS = [
  { name: `${AUTH_PARAMETER_PREFIX}/username`, env: "AUTH_USERNAME" },
  { name: `${AUTH_PARAMETER_PREFIX}/password-hash`, env: "AUTH_PASSWORD_HASH" },
  { name: `${AUTH_PARAMETER_PREFIX}/session-secret`, env: "SESSION_SECRET" },
] as const;

/** EC2 の中で、コンテナに渡す設定を一時的に置くファイル（/run はメモリ上で、再起動すると消える） */
const AUTH_ENV_DIR = "/run/bookkeeper";
const AUTH_ENV_FILE = `${AUTH_ENV_DIR}/auth.env`;

export interface BookkeeperStackProps extends cdk.StackProps {
  /** テストでイメージのビルドの元を差し替えるため（既定はリポジトリのルート） */
  readonly imageDirectory?: string;
}

/**
 * BookKeeper を EC2 で動かすスタック（フェーズ3：公開しない検証用）。
 *
 * - VPC はパブリックサブネットだけ（1 つの AZ）。NAT ゲートウェイは使わない（料金が高い）。
 *   EC2 はパブリック IPv4 で外（ECR・SSM・openBD）に出る
 * - セキュリティグループの受信ルールはなし。外からは一切つながらない。
 *   人は SSM のポートフォワーディングで接続する
 * - イメージは cdk deploy のときに ARM 用にビルドし、bootstrap の ECR に置く
 * - ログインの設定は、起動時に SSM パラメータストアから読んでコンテナに渡す
 */
export class BookkeeperStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: BookkeeperStackProps) {
    super(scope, id, props);

    const vpc = new ec2.Vpc(this, "Vpc", {
      // AZ を明示する。省くと、cdk synth のたびに AZ の一覧を AWS に問い合わせることになる
      availabilityZones: [`${props?.env?.region ?? "ap-northeast-1"}a`],
      natGateways: 0,
      subnetConfiguration: [{ name: "Public", subnetType: ec2.SubnetType.PUBLIC }],
    });

    const securityGroup = new ec2.SecurityGroup(this, "AppSecurityGroup", {
      vpc,
      description: "BookKeeper: no inbound rules (access via SSM only)",
      // 外への通信（ECR からのイメージの取得、SSM、openBD）は許可する
      allowAllOutbound: true,
    });

    // t4g は ARM（Graviton）なので、イメージも ARM 用にビルドする
    const image = new ecrAssets.DockerImageAsset(this, "AppImage", {
      directory: props?.imageDirectory ?? REPO_ROOT,
      platform: ecrAssets.Platform.LINUX_ARM64,
    });

    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      "set -euo pipefail",
      "dnf install -y docker",
      "systemctl enable --now docker",
      // ECR にログインしてイメージを取得する（EC2 の IAM ロールの権限を使う）
      `aws ecr get-login-password --region ${this.region} | docker login --username AWS --password-stdin ${this.account}.dkr.ecr.${this.region}.${this.urlSuffix}`,
      `docker pull ${image.imageUri}`,
      // ログインの設定を SSM パラメータストアから読む（SecureString は復号して読む）。
      // 変数に入れてから使うのは、読めなかったときに set -e で止めるため
      ...AUTH_PARAMETERS.map(
        ({ name, env }) =>
          `${env}=$(aws ssm get-parameter --region ${this.region} --name ${name} --with-decryption --query Parameter.Value --output text)`,
      ),
      // root だけが読めるファイルにして、コンテナに渡したらすぐ消す
      "umask 077",
      `mkdir -p ${AUTH_ENV_DIR}`,
      `printf '%s\\n' ${AUTH_PARAMETERS.map(({ env }) => `"${env}=$${env}"`).join(" ")} > ${AUTH_ENV_FILE}`,
      // ポートは EC2 の中の 127.0.0.1 にだけ出す。DB はボリュームに置き、コンテナを作り直しても残す
      `docker run -d --name bookkeeper --restart unless-stopped -p 127.0.0.1:${APP_PORT}:${APP_PORT} -v bookkeeper-data:/data --env-file ${AUTH_ENV_FILE} ${image.imageUri}`,
      `rm -f ${AUTH_ENV_FILE}`,
    );

    const instance = new ec2.Instance(this, "AppInstance", {
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      associatePublicIpAddress: true,
      securityGroup,
      instanceType: new ec2.InstanceType(INSTANCE_TYPE),
      machineImage: ec2.MachineImage.latestAmazonLinux2023({
        cpuType: ec2.AmazonLinuxCpuType.ARM_64,
      }),
      // インスタンスメタデータ（IAM ロールの一時的な認証情報など）を、IMDSv2 でだけ取れるようにする
      requireImdsv2: true,
      // SSM で接続するための権限は、下で最小限のものを付ける。
      // ssmSessionPermissions（AWS 管理の AmazonSSMManagedInstanceCore）は、
      // ssm:GetParameter をすべてのパラメータに許可していて広すぎるので使わない
      blockDevices: [
        {
          deviceName: "/dev/xvda",
          volume: ec2.BlockDeviceVolume.ebs(8, {
            volumeType: ec2.EbsDeviceVolumeType.GP3,
            encrypted: true,
          }),
        },
      ],
      userData,
      // イメージが変わったら、EC2 を作り直して新しいイメージで起動する
      userDataCausesReplacement: true,
    });

    // EC2 の IAM ロールに、このイメージを ECR から取得する権限だけを足す
    image.repository.grantPull(instance.role);

    // Session Manager で接続するための最小限の権限（AWS の資料の「最小限の Session Manager の権限」）
    instance.role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: [
          "ssm:UpdateInstanceInformation",
          "ssmmessages:CreateControlChannel",
          "ssmmessages:CreateDataChannel",
          "ssmmessages:OpenControlChannel",
          "ssmmessages:OpenDataChannel",
        ],
        resources: ["*"],
      }),
    );

    // ログインの設定のパラメータだけを読めるようにする。
    // 復号の kms:Decrypt は足さない。AWS 管理の鍵 aws/ssm は、鍵のポリシーでアカウント内に許可している
    instance.role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter"],
        resources: [
          this.formatArn({
            service: "ssm",
            resource: "parameter",
            resourceName: `${AUTH_PARAMETER_PREFIX.slice(1)}/*`,
          }),
        ],
      }),
    );

    new cdk.CfnOutput(this, "InstanceId", { value: instance.instanceId });
    new cdk.CfnOutput(this, "PortForwardCommand", {
      description:
        "この PC の 8000 番を EC2 の中の 8000 番につなぐ（http://localhost:8000 を開く）",
      value: `aws ssm start-session --target ${instance.instanceId} --document-name AWS-StartPortForwardingSession --parameters portNumber=${APP_PORT},localPortNumber=${APP_PORT} --profile bookkeeper-dev`,
    });
  }
}
