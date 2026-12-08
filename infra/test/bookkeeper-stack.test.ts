import { Template } from "aws-cdk-lib/assertions";
import * as cdk from "aws-cdk-lib/core";
import { describe, expect, it } from "vitest";
import { BookkeeperStack } from "../lib/bookkeeper-stack.ts";

function synth(): Template {
  const app = new cdk.App();
  const stack = new BookkeeperStack(app, "TestStack", {
    env: { account: "123456789012", region: "ap-northeast-1" },
  });
  return Template.fromStack(stack);
}

describe("BookkeeperStack", () => {
  it("いまは目印のリソース（料金なし）だけを作る", () => {
    const resources = synth().toJSON().Resources ?? {};
    const types = Object.values(resources).map((r) => (r as { Type: string }).Type);
    expect(types).toEqual(["AWS::CloudFormation::WaitConditionHandle"]);
  });
});
