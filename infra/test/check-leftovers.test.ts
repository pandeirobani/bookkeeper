import { describe, expect, it } from "vitest";
import { type AwsCli, findLeftovers, STACK_NAME } from "../scripts/check-leftovers.ts";

/** 呼ばれたコマンドに応じて、決めておいた結果を返す偽物の AWS CLI */
function fakeAws(results: Record<string, unknown>, options: { stack?: boolean } = {}): AwsCli {
  return (args) => {
    const command = `${args[0]} ${args[1]}`;
    if (command === "cloudformation describe-stacks") {
      if (options.stack) return { Stacks: [{ StackName: STACK_NAME }] };
      throw new Error(`Stack with id ${STACK_NAME} does not exist`);
    }
    if (command === "sts get-caller-identity") return "123456789012";
    return results[command] ?? [];
  };
}

describe("findLeftovers", () => {
  it("何も残っていなければ空の一覧を返す", () => {
    expect(findLeftovers(fakeAws({}))).toEqual([]);
  });

  it("料金のかかるものと消し忘れを見つける", () => {
    const leftovers = findLeftovers(
      fakeAws(
        {
          "ec2 describe-instances": ["i-1"],
          "ec2 describe-network-interfaces": ["203.0.113.1"],
          "ec2 describe-addresses": ["203.0.113.1", "203.0.113.2"],
          "ec2 describe-nat-gateways": ["nat-1"],
          "ec2 describe-volumes": ["vol-1"],
          "ec2 describe-snapshots": ["snap-1"],
          "ec2 describe-vpcs": ["vpc-1"],
          "ecr describe-images": ["sha256:abc"],
          "lambda list-functions": [`${STACK_NAME}-Handler`],
          "logs describe-log-groups": [`/aws/lambda/${STACK_NAME}-Handler`],
          "s3api list-buckets": ["bookkeeperstack-maintenancebucket-abc"],
          "route53 list-hosted-zones": ["/hostedzone/Z1"],
          "route53 list-resource-record-sets": ["origin.example.com."],
        },
        { stack: true },
      ),
    );
    expect(leftovers.map((l) => l.kind)).toEqual([
      "CloudFormation のスタック",
      "EC2",
      "パブリック IPv4",
      "パブリック IPv4",
      "NAT ゲートウェイ",
      "EBS ボリューム",
      "EBS スナップショット",
      "VPC（既定でないもの）",
      "ECR のイメージ",
      "Lambda 関数",
      "ロググループ",
      "S3 バケット",
      "DNS レコード",
    ]);
    // 同じパブリック IPv4 は 1 回だけ数える
    expect(leftovers.filter((l) => l.kind === "パブリック IPv4").map((l) => l.id)).toEqual([
      "203.0.113.1",
      "203.0.113.2",
    ]);
  });

  it("bootstrap の ECR リポジトリをアカウントとリージョンから組み立てる", () => {
    const calls: string[][] = [];
    const aws: AwsCli = (args) => {
      calls.push(args);
      return fakeAws({})(args);
    };
    findLeftovers(aws);
    const ecr = calls.find((args) => args[0] === "ecr");
    expect(ecr).toContain("cdk-hnb659fds-container-assets-123456789012-ap-northeast-1");
  });

  it("スタックの確認で想定外のエラーが出たら、隠さずに投げる", () => {
    const aws: AwsCli = (args) => {
      if (args[0] === "cloudformation") throw new Error("Token has expired");
      return [];
    };
    expect(() => findLeftovers(aws)).toThrow("Token has expired");
  });
});
