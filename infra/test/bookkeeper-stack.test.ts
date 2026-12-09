import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Match, Template } from "aws-cdk-lib/assertions";
import * as cdk from "aws-cdk-lib/core";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ALLOWED_INSTANCE_TYPES,
  APP_PARAMETERS,
  BookkeeperStack,
  CLOUDFRONT_PREFIX_LIST_ID,
  ORIGIN_VERIFY_HEADER,
  ORIGIN_VERIFY_PARAMETER,
} from "../lib/bookkeeper-stack.ts";

const ZONE_NAME = "example.com";
const HOSTED_ZONE_ID = "Z0123456789ABCDEFGHIJ";

interface PolicyStatement {
  Effect: string;
  Action: string | string[];
  Resource: unknown;
}

/** スタックの IAM ポリシーの、すべての許可の文 */
function allStatements(): PolicyStatement[] {
  const policies = template.findResources("AWS::IAM::Policy");
  return Object.values(policies).flatMap(
    (policy) => policy.Properties.PolicyDocument.Statement as PolicyStatement[],
  );
}

function actionsOf(statement: PolicyStatement): string[] {
  return Array.isArray(statement.Action) ? statement.Action : [statement.Action];
}

function userDataText(): string {
  const instances = template.findResources("AWS::EC2::Instance");
  return JSON.stringify(Object.values(instances)[0].Properties.UserData);
}

let template: Template;

beforeAll(() => {
  // リポジトリ全体をイメージの元にすると遅いので、小さな Dockerfile で代わりにする
  const imageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "bookkeeper-image-"));
  fs.writeFileSync(path.join(imageDirectory, "Dockerfile"), "FROM scratch\n");

  const app = new cdk.App();
  const stack = new BookkeeperStack(app, "TestStack", {
    env: { account: "123456789012", region: "ap-northeast-1" },
    imageDirectory,
    site: { zoneName: ZONE_NAME, hostedZoneId: HOSTED_ZONE_ID },
  });
  template = Template.fromStack(stack);
});

describe("ネットワーク", () => {
  it("NAT ゲートウェイを作らない（料金が高い）", () => {
    template.resourceCountIs("AWS::EC2::NatGateway", 0);
  });

  it("プライベートサブネットを作らない", () => {
    const subnets = template.findResources("AWS::EC2::Subnet");
    for (const subnet of Object.values(subnets)) {
      expect(subnet.Properties.MapPublicIpOnLaunch).toBe(true);
    }
  });

  it("受信は CloudFront のアドレスからの 443 番だけ", () => {
    // セキュリティグループの中に書いたルールと、別のリソースにしたルールの両方を集める
    const groups = template.findResources("AWS::EC2::SecurityGroup");
    const inline = Object.values(groups).flatMap(
      (group) => (group.Properties.SecurityGroupIngress ?? []) as Record<string, unknown>[],
    );
    const separate = Object.values(template.findResources("AWS::EC2::SecurityGroupIngress")).map(
      (resource) => resource.Properties as Record<string, unknown>,
    );
    expect([...inline, ...separate]).toEqual([
      expect.objectContaining({
        IpProtocol: "tcp",
        FromPort: 443,
        ToPort: 443,
        SourcePrefixListId: CLOUDFRONT_PREFIX_LIST_ID,
      }),
    ]);
  });
});

describe("EC2", () => {
  it("組織の SCP で許可した種類のインスタンスだけを使う", () => {
    const instances = template.findResources("AWS::EC2::Instance");
    expect(Object.keys(instances)).toHaveLength(1);
    for (const instance of Object.values(instances)) {
      expect(ALLOWED_INSTANCE_TYPES).toContain(instance.Properties.InstanceType);
    }
  });

  it("IMDSv2 を必須にする", () => {
    template.hasResourceProperties("AWS::EC2::LaunchTemplate", {
      LaunchTemplateData: { MetadataOptions: { HttpTokens: "required" } },
    });
  });

  it("EBS を暗号化する", () => {
    template.hasResourceProperties("AWS::EC2::Instance", {
      BlockDeviceMappings: [Match.objectLike({ Ebs: Match.objectLike({ Encrypted: true }) })],
    });
  });

  it("IAM ロールに Session Manager で接続する最小限の権限を付ける", () => {
    const actions = allStatements().flatMap(actionsOf);
    expect(actions).toEqual(
      expect.arrayContaining([
        "ssm:UpdateInstanceInformation",
        "ssmmessages:CreateControlChannel",
        "ssmmessages:CreateDataChannel",
        "ssmmessages:OpenControlChannel",
        "ssmmessages:OpenDataChannel",
      ]),
    );
  });

  it("AWS 管理のポリシーを付けない（AmazonSSMManagedInstanceCore は全パラメータを読めて広すぎる）", () => {
    const roles = template.findResources("AWS::IAM::Role");
    for (const role of Object.values(roles)) {
      expect(role.Properties.ManagedPolicyArns ?? []).toEqual([]);
    }
  });

  it("パラメータはログインの設定と秘密のヘッダーの値だけを読める", () => {
    const parameterStatements = allStatements().filter((statement) =>
      actionsOf(statement).some((action) => action.startsWith("ssm:GetParameter")),
    );
    expect(parameterStatements).toHaveLength(1);
    expect(actionsOf(parameterStatements[0])).toEqual(["ssm:GetParameter"]);
    const resources = JSON.stringify(parameterStatements[0].Resource);
    expect(resources).toContain(":parameter/bookkeeper/auth/*");
    expect(resources).toContain(`:parameter${ORIGIN_VERIFY_PARAMETER}`);
    expect((parameterStatements[0].Resource as unknown[]).length).toBe(2);
    // ssm:* や * のような広い許可もない
    for (const statement of allStatements()) {
      for (const action of actionsOf(statement)) {
        expect(action).not.toMatch(/^(\*|ssm:\*|ssm:Get\*)$/);
      }
    }
  });

  it("起動時に SSM パラメータストアから設定を読み、コンテナに渡す", () => {
    const userData = userDataText();
    for (const { name, env } of APP_PARAMETERS) {
      expect(userData).toContain(`${env}=$(aws ssm get-parameter`);
      expect(userData).toContain(`--name ${name} --with-decryption`);
    }
    expect(userData).toContain("--env-file /run/bookkeeper/app.env");
    expect(userData).toContain("rm -f /run/bookkeeper/app.env");
  });

  it("テンプレートに秘密の値を書かない（SSM のパラメータを CloudFormation で作らない）", () => {
    template.resourceCountIs("AWS::SSM::Parameter", 0);
    const text = JSON.stringify(template.toJSON());
    expect(text).not.toContain("$argon2id$");
  });

  it("IAM ロールに管理者の権限を付けない", () => {
    const roles = template.findResources("AWS::IAM::Role");
    expect(JSON.stringify(roles)).not.toContain("AdministratorAccess");
  });

  it("コンテナのポートは EC2 の中の 127.0.0.1 にだけ出す", () => {
    expect(userDataText()).toContain("-p 127.0.0.1:8000:8000");
  });
});

describe("HTTPS（Let's Encrypt と nginx）", () => {
  it("origin.<ドメイン> の証明書を、DNS で所有を証明して取る", () => {
    expect(userDataText()).toContain(
      `certonly --dns-route53 -d origin.${ZONE_NAME} --non-interactive`,
    );
  });

  it("証明書を毎日確かめて更新する", () => {
    const userData = userDataText();
    expect(userData).toContain("OnCalendar=daily");
    expect(userData).toContain("systemctl enable --now certbot-renew.timer");
  });

  it("nginx は 443 番で受け、EC2 の中のコンテナに渡す", () => {
    const userData = userDataText();
    expect(userData).toContain("listen 443 ssl;");
    expect(userData).toContain("proxy_pass http://127.0.0.1:8000;");
  });

  it("Route 53 は _acme-challenge の TXT レコードだけを書き換えられる", () => {
    const route53Writes = allStatements().filter((statement) =>
      actionsOf(statement).includes("route53:ChangeResourceRecordSets"),
    );
    expect(route53Writes).toHaveLength(1);
    expect(JSON.stringify(route53Writes[0].Resource)).toContain(`hostedzone/${HOSTED_ZONE_ID}`);
    expect(route53Writes[0]).toMatchObject({
      Condition: {
        "ForAllValues:StringEquals": {
          "route53:ChangeResourceRecordSetsNormalizedRecordNames": [
            `_acme-challenge.origin.${ZONE_NAME}`,
          ],
          "route53:ChangeResourceRecordSetsRecordTypes": ["TXT"],
        },
      },
    });
  });

  it("origin.<ドメイン> を EC2 のパブリック IP に向ける", () => {
    template.hasResourceProperties("AWS::Route53::RecordSet", {
      Name: `origin.${ZONE_NAME}.`,
      Type: "A",
      HostedZoneId: HOSTED_ZONE_ID,
    });
  });
});

describe("CloudFront", () => {
  function distributionConfig(): Record<string, unknown> {
    const distributions = template.findResources("AWS::CloudFront::Distribution");
    expect(Object.keys(distributions)).toHaveLength(1);
    return Object.values(distributions)[0].Properties.DistributionConfig;
  }

  it("オリジンへは HTTPS（TLS 1.2）だけでつなぎ、秘密のヘッダーを付ける", () => {
    template.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        Origins: [
          Match.objectLike({
            DomainName: `origin.${ZONE_NAME}`,
            CustomOriginConfig: Match.objectLike({
              OriginProtocolPolicy: "https-only",
              OriginSSLProtocols: ["TLSv1.2"],
            }),
            OriginCustomHeaders: [Match.objectLike({ HeaderName: ORIGIN_VERIFY_HEADER })],
          }),
        ],
      }),
    });
  });

  it("秘密のヘッダーの値は、テンプレートに書かず SSM から読む", () => {
    const parameters = template.toJSON().Parameters as Record<
      string,
      { Type: string; Default: string }
    >;
    expect(Object.values(parameters)).toContainEqual(
      expect.objectContaining({
        Type: "AWS::SSM::Parameter::Value<String>",
        Default: ORIGIN_VERIFY_PARAMETER,
      }),
    );
  });

  it("利用者との通信は HTTPS にする", () => {
    const config = distributionConfig();
    const behaviors = [
      config.DefaultCacheBehavior,
      ...(config.CacheBehaviors as unknown[]),
    ] as Record<string, unknown>[];
    for (const behavior of behaviors) {
      expect(["redirect-to-https", "https-only"]).toContain(behavior.ViewerProtocolPolicy);
    }
  });

  it("/api/* はキャッシュせず、利用者の IP と Cookie をオリジンに渡す", () => {
    const config = distributionConfig();
    const api = (config.CacheBehaviors as Record<string, unknown>[]).find(
      (behavior) => behavior.PathPattern === "/api/*",
    );
    // CachingDisabled（AWS の管理のキャッシュポリシー）
    expect(api?.CachePolicyId).toBe("4135ea2d-6df8-44a3-9df3-4b5a84be39ad");
    template.hasResourceProperties("AWS::CloudFront::OriginRequestPolicy", {
      OriginRequestPolicyConfig: Match.objectLike({
        CookiesConfig: { CookieBehavior: "all" },
        HeadersConfig: {
          HeaderBehavior: "whitelist",
          Headers: Match.arrayWith(["CloudFront-Viewer-Address", "X-Requested-With"]),
        },
      }),
    });
  });

  it("Host はオリジンに渡さない（オリジンの証明書を origin.<ドメイン> で確かめるため）", () => {
    const policies = template.findResources("AWS::CloudFront::OriginRequestPolicy");
    expect(JSON.stringify(policies).toLowerCase()).not.toContain('"host"');
  });

  it("セキュリティヘッダー（HSTS など）を付ける", () => {
    const config = distributionConfig();
    // SecurityHeadersPolicy（AWS の管理のレスポンスヘッダーポリシー）
    const securityHeaders = "67f7725c-6f97-4210-82d7-5512b31e9d03";
    expect((config.DefaultCacheBehavior as Record<string, unknown>).ResponseHeadersPolicyId).toBe(
      securityHeaders,
    );
  });
});
