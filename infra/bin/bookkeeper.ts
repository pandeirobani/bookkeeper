#!/usr/bin/env node
import * as cdk from "aws-cdk-lib/core";
import { BookkeeperStack } from "../lib/bookkeeper-stack.ts";

/** リソースは東京リージョンにだけ作る（組織の SCP でも東京以外は拒否している） */
const REGION = "ap-northeast-1";

const app = new cdk.App();
new BookkeeperStack(app, "BookkeeperStack", {
  // アカウントは、実行したときのプロファイル（bookkeeper-dev）から決まる
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: REGION },
});
