import * as path from "node:path";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecrAssets from "aws-cdk-lib/aws-ecr-assets";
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
      // ポートは EC2 の中の 127.0.0.1 にだけ出す。DB はボリュームに置き、コンテナを作り直しても残す
      `docker run -d --name bookkeeper --restart unless-stopped -p 127.0.0.1:${APP_PORT}:${APP_PORT} -v bookkeeper-data:/data ${image.imageUri}`,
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
      // SSM で接続するための権限（AmazonSSMManagedInstanceCore）を IAM ロールに付ける
      ssmSessionPermissions: true,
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

    new cdk.CfnOutput(this, "InstanceId", { value: instance.instanceId });
    new cdk.CfnOutput(this, "PortForwardCommand", {
      description:
        "この PC の 8000 番を EC2 の中の 8000 番につなぐ（http://localhost:8000 を開く）",
      value: `aws ssm start-session --target ${instance.instanceId} --document-name AWS-StartPortForwardingSession --parameters portNumber=${APP_PORT},localPortNumber=${APP_PORT} --profile bookkeeper-dev`,
    });
  }
}
