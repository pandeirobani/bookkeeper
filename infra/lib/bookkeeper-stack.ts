import * as cdk from "aws-cdk-lib/core";
import type { Construct } from "constructs";

/**
 * BookKeeper を AWS で動かすためのリソースをまとめたスタック。
 * フェーズ3で EC2 などを足す。
 */
export class BookkeeperStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // CloudFormation はリソースが 1 つもないテンプレートを受け付けないので、
    // 本物のリソースを足すまでの目印として、料金のかからないリソースを置く
    new cdk.CfnWaitConditionHandle(this, "Placeholder");
  }
}
