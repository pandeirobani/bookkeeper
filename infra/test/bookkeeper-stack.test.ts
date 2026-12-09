import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Match, Template } from "aws-cdk-lib/assertions";
import * as cdk from "aws-cdk-lib/core";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ALLOWED_INSTANCE_TYPES,
  AUTH_PARAMETERS,
  BookkeeperStack,
} from "../lib/bookkeeper-stack.ts";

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

  it("セキュリティグループの受信ルールがない（外からは一切つながらない）", () => {
    template.resourceCountIs("AWS::EC2::SecurityGroupIngress", 0);
    const groups = template.findResources("AWS::EC2::SecurityGroup");
    for (const group of Object.values(groups)) {
      expect(group.Properties.SecurityGroupIngress ?? []).toEqual([]);
    }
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

  it("パラメータはログインの設定（/bookkeeper/auth/*）だけを読める", () => {
    const parameterStatements = allStatements().filter((statement) =>
      actionsOf(statement).some((action) => action.startsWith("ssm:GetParameter")),
    );
    expect(parameterStatements).toHaveLength(1);
    expect(actionsOf(parameterStatements[0])).toEqual(["ssm:GetParameter"]);
    expect(JSON.stringify(parameterStatements[0].Resource)).toContain(
      ":parameter/bookkeeper/auth/*",
    );
    // ssm:* や * のような広い許可もない
    for (const statement of allStatements()) {
      for (const action of actionsOf(statement)) {
        expect(action).not.toMatch(/^(\*|ssm:\*|ssm:Get\*)$/);
      }
    }
  });

  it("起動時に SSM パラメータストアからログインの設定を読み、コンテナに渡す", () => {
    const userData = userDataText();
    for (const { name, env } of AUTH_PARAMETERS) {
      expect(userData).toContain(`${env}=$(aws ssm get-parameter`);
      expect(userData).toContain(`--name ${name} --with-decryption`);
    }
    expect(userData).toContain("--env-file /run/bookkeeper/auth.env");
    expect(userData).toContain("rm -f /run/bookkeeper/auth.env");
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
