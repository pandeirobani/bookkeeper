import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Match, Template } from "aws-cdk-lib/assertions";
import * as cdk from "aws-cdk-lib/core";
import { beforeAll, describe, expect, it } from "vitest";
import { ALLOWED_INSTANCE_TYPES, BookkeeperStack } from "../lib/bookkeeper-stack.ts";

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

  it("IAM ロールに SSM で接続する権限を付ける", () => {
    template.hasResourceProperties("AWS::IAM::Role", {
      ManagedPolicyArns: Match.arrayWith([
        Match.objectLike({
          "Fn::Join": Match.arrayWith([
            Match.arrayWith([Match.stringLikeRegexp("AmazonSSMManagedInstanceCore")]),
          ]),
        }),
      ]),
    });
  });

  it("IAM ロールに管理者の権限を付けない", () => {
    const roles = template.findResources("AWS::IAM::Role");
    expect(JSON.stringify(roles)).not.toContain("AdministratorAccess");
  });

  it("コンテナのポートは EC2 の中の 127.0.0.1 にだけ出す", () => {
    const instances = template.findResources("AWS::EC2::Instance");
    const userData = JSON.stringify(Object.values(instances)[0].Properties.UserData);
    expect(userData).toContain("-p 127.0.0.1:8000:8000");
  });
});
