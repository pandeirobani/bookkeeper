#!/usr/bin/env node
import * as cdk from "aws-cdk-lib/core";
import { BookkeeperStack } from "../lib/bookkeeper-stack.ts";

/** リソースは東京リージョンにだけ作る（組織の SCP でも東京以外は拒否している） */
const REGION = "ap-northeast-1";

const app = new cdk.App();

/** cdk.json の context から、必須の値を読む */
function requiredContext(key: string): string {
  const value: unknown = app.node.tryGetContext(key);
  if (typeof value !== "string" || value === "") {
    throw new Error(`cdk.json の context に ${key} を設定してください`);
  }
  return value;
}

new BookkeeperStack(app, "BookkeeperStack", {
  // アカウントは、実行したときのプロファイル（bookkeeper-dev）から決まる
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: REGION },
  // 買ったドメインと、そのホストゾーン（秘密の情報ではない）
  site: {
    zoneName: requiredContext("bookkeeper:zoneName"),
    hostedZoneId: requiredContext("bookkeeper:hostedZoneId"),
  },
});
