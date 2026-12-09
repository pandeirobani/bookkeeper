import * as path from "node:path";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecrAssets from "aws-cdk-lib/aws-ecr-assets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as ssm from "aws-cdk-lib/aws-ssm";
import * as cdk from "aws-cdk-lib/core";
import type { Construct } from "constructs";

/** リポジトリのルート（本番用の Dockerfile がある場所） */
const REPO_ROOT = path.join(import.meta.dirname, "..", "..");

/** 組織の SCP（deny-costly-resources）で許可しているインスタンスの種類 */
export const ALLOWED_INSTANCE_TYPES = ["t4g.nano", "t4g.micro", "t4g.small"];

/** コンテナを動かす EC2 の種類。nano（メモリ 0.5GB）では Docker と Python に足りない恐れがある */
const INSTANCE_TYPE = "t4g.micro";

/** コンテナのポート。EC2 の中の 127.0.0.1 にだけ出し、nginx が HTTPS で受けて転送する */
const APP_PORT = 8000;

/**
 * CloudFront がオリジンにつなぐときのアドレスの一覧（AWS 管理のプレフィックスリスト
 * com.amazonaws.global.cloudfront.origin-facing の ap-northeast-1 での ID）。
 * セキュリティグループのルール 55 個分として数えられる
 */
export const CLOUDFRONT_PREFIX_LIST_ID = "pl-58a04531";

/** CloudFront がオリジンへのリクエストに付ける秘密のヘッダー（backend/app/origin.py） */
export const ORIGIN_VERIFY_HEADER = "X-Origin-Verify";

/** 秘密のヘッダーの値を置く SSM パラメータ（String。CloudFront の設定で読むため SecureString にできない） */
export const ORIGIN_VERIFY_PARAMETER = "/bookkeeper/origin/verify-secret";

/**
 * ログインの設定を置く SSM パラメータストアの場所（backend/app/auth.py、docs/auth.md）。
 * 値は CDK では作らない。CloudFormation は SecureString を作れず、秘密の値をテンプレートに
 * 残さないため、人が CLI で作る（docs/aws.md）
 */
export const AUTH_PARAMETER_PREFIX = "/bookkeeper/auth";

/** 起動時に読むパラメータの名前と、コンテナに渡す環境変数の名前 */
export const APP_PARAMETERS = [
  { name: `${AUTH_PARAMETER_PREFIX}/username`, env: "AUTH_USERNAME" },
  { name: `${AUTH_PARAMETER_PREFIX}/password-hash`, env: "AUTH_PASSWORD_HASH" },
  { name: `${AUTH_PARAMETER_PREFIX}/session-secret`, env: "SESSION_SECRET" },
  { name: ORIGIN_VERIFY_PARAMETER, env: "ORIGIN_VERIFY_SECRET" },
] as const;

/** EC2 の中で、コンテナに渡す設定を一時的に置くファイル（/run はメモリ上で、再起動すると消える） */
const APP_ENV_DIR = "/run/bookkeeper";
const APP_ENV_FILE = `${APP_ENV_DIR}/app.env`;

/**
 * EC2 を動かす時間（日本時間）。平日 8:00〜20:00 に公開し、夜と土日は止めて料金を抑える。
 * 起動は、コンテナが立ち上がるまでの時間を見込んで 10 分早くする
 */
export const SCHEDULE_TIMEZONE = "Asia/Tokyo";
export const START_SCHEDULE = "cron(50 7 ? * MON-FRI *)";
export const STOP_SCHEDULE = "cron(0 20 ? * MON-FRI *)";

/** 止めている間に CloudFront が返すページ（infra/maintenance/。S3 の maintenance/ に置く） */
export const MAINTENANCE_PAGE = "/maintenance/index.html";
const MAINTENANCE_DIR = path.join(import.meta.dirname, "..", "maintenance");

/** 起動のたびに、自分のパブリック IP を Route 53 に書き込むスクリプト */
const UPDATE_DNS_SCRIPT = "/usr/local/bin/update-origin-dns";

/**
 * 公開しているデモ環境として、コンテナの起動のたびにデータをサンプルに戻す（backend/app/demo_reset.py）。
 * EC2 は平日の毎朝起動するので、毎朝初期化される
 */
export const DEMO_RESET_ENV = "DEMO_RESET_ON_START";

/** Let's Encrypt の証明書を取る certbot を入れる場所 */
const CERTBOT = "/opt/certbot/bin/certbot";

export interface SiteConfig {
  /** 買ったドメイン（Route 53 のホストゾーンの名前）。例：example.com */
  readonly zoneName: string;
  /** そのホストゾーンの ID（Z で始まる） */
  readonly hostedZoneId: string;
}

export interface BookkeeperStackProps extends cdk.StackProps {
  readonly site: SiteConfig;
  /** テストでイメージのビルドの元を差し替えるため（既定はリポジトリのルート） */
  readonly imageDirectory?: string;
}

/**
 * BookKeeper を EC2 で動かし、CloudFront で HTTPS にして公開するスタック。
 *
 * 利用者 ─HTTPS→ CloudFront（*.cloudfront.net）─HTTPS＋秘密のヘッダー→ EC2 の nginx → コンテナ
 *
 * - VPC はパブリックサブネットだけ（1 つの AZ）。NAT ゲートウェイは使わない（料金が高い）。
 *   EC2 はパブリック IPv4 で外（ECR・SSM・openBD・Let's Encrypt）に出る
 * - セキュリティグループは、CloudFront のアドレスからの 443 番だけを受け付ける
 * - EC2 は origin.<ドメイン> の名前で、Let's Encrypt の証明書を持つ（CloudFront は
 *   オリジンに、信頼できる認証局の証明書を求める）。所有の証明は Route 53 の DNS で行う
 * - 他人の CloudFront も同じアドレスから来るので、秘密のヘッダーをアプリで確かめる
 * - ログインの設定と秘密のヘッダーの値は、起動時に SSM パラメータストアから読む
 * - EventBridge Scheduler で、平日の夜と土日は EC2 を止める。止めるとパブリック IP が変わるので、
 *   EC2 が起動のたびに origin.<ドメイン> の A レコードを書き換える。止めている間は、
 *   CloudFront が S3 に置いたページを返す
 */
export class BookkeeperStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: BookkeeperStackProps) {
    super(scope, id, props);

    const originDomainName = `origin.${props.site.zoneName}`;

    const vpc = new ec2.Vpc(this, "Vpc", {
      // AZ を明示する。省くと、cdk synth のたびに AZ の一覧を AWS に問い合わせることになる
      availabilityZones: [`${props.env?.region ?? "ap-northeast-1"}a`],
      natGateways: 0,
      subnetConfiguration: [{ name: "Public", subnetType: ec2.SubnetType.PUBLIC }],
    });

    const securityGroup = new ec2.SecurityGroup(this, "AppSecurityGroup", {
      vpc,
      description: "BookKeeper: HTTPS from CloudFront only",
      // 外への通信（ECR、SSM、openBD、Let's Encrypt）は許可する
      allowAllOutbound: true,
    });
    securityGroup.addIngressRule(
      ec2.Peer.prefixList(CLOUDFRONT_PREFIX_LIST_ID),
      ec2.Port.tcp(443),
      "HTTPS from CloudFront",
    );

    // t4g は ARM（Graviton）なので、イメージも ARM 用にビルドする
    const image = new ecrAssets.DockerImageAsset(this, "AppImage", {
      directory: props.imageDirectory ?? REPO_ROOT,
      platform: ecrAssets.Platform.LINUX_ARM64,
    });

    // nginx：CloudFront からの HTTPS を受け、EC2 の中のコンテナ（127.0.0.1:8000）に渡す
    const nginxConf = [
      "server {",
      "    listen 443 ssl;",
      `    server_name ${originDomainName};`,
      `    ssl_certificate /etc/letsencrypt/live/${originDomainName}/fullchain.pem;`,
      `    ssl_certificate_key /etc/letsencrypt/live/${originDomainName}/privkey.pem;`,
      "    ssl_protocols TLSv1.2 TLSv1.3;",
      "    client_max_body_size 1m;",
      "    location / {",
      `        proxy_pass http://127.0.0.1:${APP_PORT};`,
      "        proxy_set_header Host $host;",
      "    }",
      "}",
    ].join("\n");

    // 起動のたびに、IMDSv2 から自分のパブリック IP を読み、origin.<ドメイン> の A レコードに書き込む。
    // 止めて起動するとパブリック IP が変わるため（Elastic IP は止めている間も料金がかかるので使わない）
    const changeBatch = JSON.stringify({
      Changes: [
        {
          Action: "UPSERT",
          ResourceRecordSet: {
            Name: originDomainName,
            Type: "A",
            TTL: 60,
            ResourceRecords: [{ Value: "IP_ADDRESS" }],
          },
        },
      ],
    }).replace("IP_ADDRESS", "'\"$IP\"'");
    const updateDnsScript = [
      "#!/bin/bash",
      "set -euo pipefail",
      'TOKEN=$(curl -sSf -X PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 60")',
      'IP=$(curl -sSf -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/public-ipv4)',
      `aws route53 change-resource-record-sets --region ${this.region} --hosted-zone-id ${props.site.hostedZoneId} --change-batch '${changeBatch}'`,
    ].join("\n");

    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      "set -euo pipefail",
      "dnf install -y docker nginx python3",
      "systemctl enable --now docker",

      // origin.<ドメイン> を自分の IP に向ける。起動のたびに動くよう systemd のサービスにする
      `cat > ${UPDATE_DNS_SCRIPT} <<'EOF'`,
      updateDnsScript,
      "EOF",
      `chmod 755 ${UPDATE_DNS_SCRIPT}`,
      "cat > /etc/systemd/system/update-origin-dns.service <<'EOF'",
      "[Unit]",
      "Wants=network-online.target",
      "After=network-online.target",
      "[Service]",
      "Type=oneshot",
      `ExecStart=${UPDATE_DNS_SCRIPT}`,
      "Restart=on-failure",
      "RestartSec=10",
      "[Install]",
      "WantedBy=multi-user.target",
      "EOF",
      // 10 分ごとにも書き直す。レコードが消されたり変えられたりしても、自分で直す（書き換えは無料）
      "cat > /etc/systemd/system/update-origin-dns.timer <<'EOF'",
      "[Timer]",
      "OnUnitActiveSec=10min",
      "[Install]",
      "WantedBy=timers.target",
      "EOF",
      "systemctl daemon-reload",
      "systemctl enable --now update-origin-dns.service update-origin-dns.timer",

      // Let's Encrypt の証明書を取る。所有の証明は Route 53 に TXT レコードを書いて行う（DNS-01）。
      // 80 番を開けずに済む。certbot は公式の手順どおり Python の仮想環境に入れる
      "python3 -m venv /opt/certbot",
      "/opt/certbot/bin/pip install --quiet certbot certbot-dns-route53",
      `${CERTBOT} certonly --dns-route53 -d ${originDomainName} --non-interactive --agree-tos --register-unsafely-without-email`,
      // 証明書の期限は 90 日。毎日確かめて、近ければ更新し、nginx に読み込み直させる
      "cat > /etc/systemd/system/certbot-renew.service <<'EOF'",
      "[Service]",
      "Type=oneshot",
      `ExecStart=${CERTBOT} renew --quiet --deploy-hook "systemctl reload nginx"`,
      "EOF",
      "cat > /etc/systemd/system/certbot-renew.timer <<'EOF'",
      "[Timer]",
      "OnCalendar=daily",
      "RandomizedDelaySec=1h",
      "Persistent=true",
      "[Install]",
      "WantedBy=timers.target",
      "EOF",
      "systemctl daemon-reload",
      "systemctl enable --now certbot-renew.timer",

      `cat > /etc/nginx/conf.d/bookkeeper.conf <<'EOF'`,
      nginxConf,
      "EOF",
      "systemctl enable --now nginx",

      // ECR にログインしてイメージを取得する（EC2 の IAM ロールの権限を使う）
      `aws ecr get-login-password --region ${this.region} | docker login --username AWS --password-stdin ${this.account}.dkr.ecr.${this.region}.${this.urlSuffix}`,
      `docker pull ${image.imageUri}`,
      // ログインの設定と秘密のヘッダーの値を SSM パラメータストアから読む（SecureString は復号）。
      // 変数に入れてから使うのは、読めなかったときに set -e で止めるため
      ...APP_PARAMETERS.map(
        ({ name, env }) =>
          `${env}=$(aws ssm get-parameter --region ${this.region} --name ${name} --with-decryption --query Parameter.Value --output text)`,
      ),
      // root だけが読めるファイルにして、コンテナに渡したらすぐ消す
      "umask 077",
      `mkdir -p ${APP_ENV_DIR}`,
      `printf '%s\\n' ${APP_PARAMETERS.map(({ env }) => `"${env}=$${env}"`).join(" ")} > ${APP_ENV_FILE}`,
      // ポートは EC2 の中の 127.0.0.1 にだけ出す。DB はボリュームに置き、コンテナを作り直しても残す
      `docker run -d --name bookkeeper --restart unless-stopped -p 127.0.0.1:${APP_PORT}:${APP_PORT} -v bookkeeper-data:/data --env-file ${APP_ENV_FILE} -e ${DEMO_RESET_ENV}=true ${image.imageUri}`,
      `rm -f ${APP_ENV_FILE}`,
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

    // 起動時に読むパラメータだけを読めるようにする。
    // 復号の kms:Decrypt は足さない。AWS 管理の鍵 aws/ssm は、鍵のポリシーでアカウント内に許可している
    instance.role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter"],
        resources: [`${AUTH_PARAMETER_PREFIX}/*`, ORIGIN_VERIFY_PARAMETER].map((name) =>
          this.formatArn({ service: "ssm", resource: "parameter", resourceName: name.slice(1) }),
        ),
      }),
    );

    // certbot が Route 53 で所有を証明するための権限。
    // 書き換えられるのは、このドメインの _acme-challenge の TXT レコードだけ
    const hostedZone = route53.HostedZone.fromHostedZoneAttributes(this, "HostedZone", {
      hostedZoneId: props.site.hostedZoneId,
      zoneName: props.site.zoneName,
    });
    instance.role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["route53:ChangeResourceRecordSets"],
        resources: [hostedZone.hostedZoneArn],
        conditions: {
          "ForAllValues:StringEquals": {
            "route53:ChangeResourceRecordSetsNormalizedRecordNames": [
              `_acme-challenge.${originDomainName}`,
            ],
            "route53:ChangeResourceRecordSetsRecordTypes": ["TXT"],
          },
        },
      }),
    );
    // 起動のたびに、origin.<ドメイン> の A レコードだけを書き換えられる
    instance.role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["route53:ChangeResourceRecordSets"],
        resources: [hostedZone.hostedZoneArn],
        conditions: {
          "ForAllValues:StringEquals": {
            "route53:ChangeResourceRecordSetsNormalizedRecordNames": [originDomainName],
            "route53:ChangeResourceRecordSetsRecordTypes": ["A"],
            "route53:ChangeResourceRecordSetsActions": ["UPSERT"],
          },
        },
      }),
    );
    instance.role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        // certbot がホストゾーンを探し、変更が反映されたかを確かめるため
        actions: ["route53:ListHostedZones", "route53:GetChange"],
        resources: ["*"],
      }),
    );

    // origin.<ドメイン> の A レコードは CDK では作らない。EC2 が起動のたびに書き換えるので、
    // CloudFormation の記録と実物がずれるため（cdk destroy の後に残る。docs/aws.md）

    const origin = new origins.HttpOrigin(originDomainName, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
      originSslProtocols: [cloudfront.OriginSslPolicy.TLS_V1_2],
      // 止めている間は IP に届かない。待ち時間を短くして、早く「公開時間外」のページを返す
      connectionTimeout: cdk.Duration.seconds(5),
      connectionAttempts: 2,
      customHeaders: {
        // 値はデプロイのときに SSM パラメータストアから読む（テンプレートには名前だけが残る）
        [ORIGIN_VERIFY_HEADER]: ssm.StringParameter.valueForStringParameter(
          this,
          ORIGIN_VERIFY_PARAMETER,
        ),
      },
    });

    // API はキャッシュしない。Cookie（ログイン）・クエリ・必要なヘッダーをオリジンに渡す。
    // Host は渡さない（渡すと、オリジンの証明書を cloudfront.net の名前で確かめることになる）
    const apiOriginRequestPolicy = new cloudfront.OriginRequestPolicy(this, "ApiOriginRequest", {
      cookieBehavior: cloudfront.OriginRequestCookieBehavior.all(),
      queryStringBehavior: cloudfront.OriginRequestQueryStringBehavior.all(),
      headerBehavior: cloudfront.OriginRequestHeaderBehavior.allowList(
        // 利用者の IP（ログインの失敗を数える）
        "CloudFront-Viewer-Address",
        // CSRF 対策のヘッダー（backend/app/auth_middleware.py）
        "X-Requested-With",
        "Content-Type",
        "Accept",
      ),
    });

    // 止めている間のページ。S3 は公開せず、CloudFront からだけ読める（OAC）
    const maintenanceBucket = new s3.Bucket(this, "MaintenanceBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    new s3deploy.BucketDeployment(this, "MaintenancePage", {
      sources: [s3deploy.Source.asset(MAINTENANCE_DIR)],
      destinationBucket: maintenanceBucket,
      destinationKeyPrefix: "maintenance/",
    });
    const maintenanceOrigin = origins.S3BucketOrigin.withOriginAccessControl(maintenanceBucket);

    // 画面のファイルのキャッシュ。最小 TTL を 0 にして、アプリの Cache-Control に従わせる。
    // AWS 管理の CachingOptimized は最小 TTL が 1 秒で、no-store でも CloudFront にキャッシュが残り、
    // EC2 を止めている間にその古い index.html を返してしまう。
    // AWS 管理の UseOriginCacheControlHeaders は Host をキーに含めて渡すので使わない
    const frontendCachePolicy = new cloudfront.CachePolicy(this, "FrontendCache", {
      comment: "BookKeeper: follow the origin Cache-Control",
      minTtl: cdk.Duration.seconds(0),
      defaultTtl: cdk.Duration.seconds(0),
      maxTtl: cdk.Duration.days(365),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
      headerBehavior: cloudfront.CacheHeaderBehavior.none(),
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.none(),
    });

    const distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: "BookKeeper",
      // 画面のファイル。ファイル名に内容のハッシュが入る assets/ は長く、index.html はキャッシュしない
      // （どちらもアプリが Cache-Control で指定している。backend/app/frontend.py）
      defaultBehavior: {
        origin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        cachePolicy: frontendCachePolicy,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
      },
      additionalBehaviors: {
        "/api/*": {
          origin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: apiOriginRequestPolicy,
          responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        },
        "/maintenance/*": {
          origin: maintenanceOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
          responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        },
      },
      // EC2 に届かない（止めている）ときは「公開時間外」のページを返す。
      // 起動したらすぐ戻るよう、このエラーはほとんどキャッシュしない
      errorResponses: [502, 503, 504].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 503,
        responsePagePath: MAINTENANCE_PAGE,
        ttl: cdk.Duration.seconds(10),
      })),
      // 日本を含む地域の拠点だけを使う
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
    });

    // EventBridge Scheduler で、決まった時刻に EC2 を起動する・止める。
    // Scheduler に渡すロールは、この EC2 1 台の起動と停止だけができる
    const schedulerRole = new iam.Role(this, "SchedulerRole", {
      assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com", {
        conditions: { StringEquals: { "aws:SourceAccount": this.account } },
      }),
    });
    const instanceArn = this.formatArn({
      service: "ec2",
      resource: "instance",
      resourceName: instance.instanceId,
    });
    schedulerRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["ec2:StartInstances", "ec2:StopInstances"],
        resources: [instanceArn],
      }),
    );
    const schedules = [
      { id: "StartSchedule", action: "startInstances", expression: START_SCHEDULE },
      { id: "StopSchedule", action: "stopInstances", expression: STOP_SCHEDULE },
    ];
    for (const { id, action, expression } of schedules) {
      new scheduler.CfnSchedule(this, id, {
        scheduleExpression: expression,
        scheduleExpressionTimezone: SCHEDULE_TIMEZONE,
        flexibleTimeWindow: { mode: "OFF" },
        target: {
          arn: `arn:${this.partition}:scheduler:::aws-sdk:ec2:${action}`,
          roleArn: schedulerRole.roleArn,
          input: JSON.stringify({ InstanceIds: [instance.instanceId] }),
          retryPolicy: { maximumRetryAttempts: 3 },
        },
      });
    }

    new cdk.CfnOutput(this, "Url", { value: `https://${distribution.distributionDomainName}` });
    new cdk.CfnOutput(this, "InstanceId", { value: instance.instanceId });
    new cdk.CfnOutput(this, "PortForwardCommand", {
      description: "うまく動かないときの調査用。この PC の 8000 番を EC2 の中の 8000 番につなぐ",
      value: `aws ssm start-session --target ${instance.instanceId} --document-name AWS-StartPortForwardingSession --parameters portNumber=${APP_PORT},localPortNumber=${APP_PORT} --profile bookkeeper-dev`,
    });
  }
}
