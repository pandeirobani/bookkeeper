/**
 * cdk destroy のあとに、料金がかかるものや消し忘れが残っていないかを確かめる。
 *
 *   npm run check:leftovers
 *
 * - AWS CLI を読み取り専用のプロファイル（bookkeeper-dev-readonly）で呼ぶ。書き込みはしない
 * - 残り物が見つかったら終了コード 1、なければ 0 で終わる
 * - bootstrap のもの（CDKToolkit スタック・S3・ECR のリポジトリ）、最初からある既定の VPC、
 *   続けて使うドメインのホストゾーンは、残っていてよいものとして数えない
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const PROFILE = "bookkeeper-dev-readonly";
export const REGION = "ap-northeast-1";
export const STACK_NAME = "BookkeeperStack";

/** AWS CLI を呼んで、JSON の結果を返す関数（テストでは偽物に差し替える） */
export type AwsCli = (args: string[]) => unknown;

export interface Leftover {
  /** 何が残っているか */
  readonly kind: string;
  /** 見分けるための ID や名前 */
  readonly id: string;
  /** なぜ問題か（料金など） */
  readonly note: string;
}

export const runAwsCli: AwsCli = (args) => {
  const output = execFileSync(
    "aws",
    [...args, "--profile", PROFILE, "--region", REGION, "--output", "json"],
    // シェルを通さない（引数の空白やかっこが崩れないように）。Windows の AWS CLI v2 は aws.exe
    // 標準エラーは画面に出さず、失敗したときのエラーの内容に含める
    { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] },
  );
  return output.trim() === "" ? null : JSON.parse(output);
};

function stackExists(aws: AwsCli): boolean {
  try {
    aws(["cloudformation", "describe-stacks", "--stack-name", STACK_NAME]);
    return true;
  } catch (error) {
    if (String(error).includes("does not exist")) return false;
    throw error;
  }
}

/** 残り物を探す。見つかったものの一覧を返す */
export function findLeftovers(aws: AwsCli): Leftover[] {
  const leftovers: Leftover[] = [];

  if (stackExists(aws)) {
    leftovers.push({
      kind: "CloudFormation のスタック",
      id: STACK_NAME,
      note: "cdk destroy がまだ",
    });
  }

  const instances = aws([
    "ec2",
    "describe-instances",
    "--filters",
    "Name=instance-state-name,Values=pending,running,stopping,stopped",
    "--query",
    "Reservations[].Instances[].InstanceId",
  ]) as string[];
  for (const id of instances) {
    leftovers.push({
      kind: "EC2",
      id,
      note: "動いている間は時間で料金（止めていても EBS は料金）",
    });
  }

  const publicIps = aws([
    "ec2",
    "describe-network-interfaces",
    "--query",
    "NetworkInterfaces[?Association.PublicIp!=null].Association.PublicIp",
  ]) as string[];
  const elasticIps = aws([
    "ec2",
    "describe-addresses",
    "--query",
    "Addresses[].PublicIp",
  ]) as string[];
  for (const ip of new Set([...publicIps, ...elasticIps])) {
    leftovers.push({ kind: "パブリック IPv4", id: ip, note: "使っていなくても時間で料金" });
  }

  const natGateways = aws([
    "ec2",
    "describe-nat-gateways",
    "--filter",
    "Name=state,Values=pending,available",
    "--query",
    "NatGateways[].NatGatewayId",
  ]) as string[];
  for (const id of natGateways) {
    leftovers.push({ kind: "NAT ゲートウェイ", id, note: "時間で料金（高い）" });
  }

  const volumes = aws(["ec2", "describe-volumes", "--query", "Volumes[].VolumeId"]) as string[];
  for (const id of volumes) {
    leftovers.push({ kind: "EBS ボリューム", id, note: "容量で料金" });
  }

  const snapshots = aws([
    "ec2",
    "describe-snapshots",
    "--owner-ids",
    "self",
    "--query",
    "Snapshots[].SnapshotId",
  ]) as string[];
  for (const id of snapshots) {
    leftovers.push({ kind: "EBS スナップショット", id, note: "容量で料金" });
  }

  const vpcs = aws([
    "ec2",
    "describe-vpcs",
    "--query",
    "Vpcs[?IsDefault==`false`].VpcId",
  ]) as string[];
  for (const id of vpcs) {
    leftovers.push({ kind: "VPC（既定でないもの）", id, note: "VPC 自体は無料だが、消し忘れの印" });
  }

  const account = aws(["sts", "get-caller-identity", "--query", "Account"]) as string;
  const repository = `cdk-hnb659fds-container-assets-${account}-${REGION}`;
  const images = aws([
    "ecr",
    "describe-images",
    "--repository-name",
    repository,
    "--query",
    "imageDetails[].imageDigest",
  ]) as string[];
  for (const digest of images) {
    leftovers.push({
      kind: "ECR のイメージ",
      id: digest,
      note: `容量で料金（${repository}）。cdk destroy では消えない`,
    });
  }

  const functions = aws([
    "lambda",
    "list-functions",
    "--query",
    `Functions[?starts_with(FunctionName, '${STACK_NAME}')].FunctionName`,
  ]) as string[];
  for (const name of functions) {
    leftovers.push({ kind: "Lambda 関数", id: name, note: "消し忘れの印" });
  }

  const logGroups = aws([
    "logs",
    "describe-log-groups",
    "--log-group-name-prefix",
    `/aws/lambda/${STACK_NAME}`,
    "--query",
    "logGroups[].logGroupName",
  ]) as string[];
  for (const name of logGroups) {
    leftovers.push({
      kind: "ロググループ",
      id: name,
      note: "容量で料金。cdk destroy では消えない",
    });
  }

  // 止めている間のページを置く S3 バケット（名前はスタックの名前の小文字で始まる）
  const buckets = aws([
    "s3api",
    "list-buckets",
    "--query",
    `Buckets[?starts_with(Name, '${STACK_NAME.toLowerCase()}-')].Name`,
  ]) as string[];
  for (const name of buckets) {
    leftovers.push({ kind: "S3 バケット", id: name, note: "容量で料金。消し忘れの印" });
  }

  // EC2 が起動のたびに書き込む origin.<ドメイン> の A レコード。CloudFormation の外で作るので、
  // cdk destroy では消えない。ホストゾーンとドメインは続けて使うので数えない
  const zoneIds = aws(["route53", "list-hosted-zones", "--query", "HostedZones[].Id"]) as string[];
  for (const zoneId of zoneIds) {
    const records = aws([
      "route53",
      "list-resource-record-sets",
      "--hosted-zone-id",
      zoneId,
      "--query",
      "ResourceRecordSets[?Type=='A' && starts_with(Name, 'origin.')].Name",
    ]) as string[];
    for (const name of records) {
      leftovers.push({
        kind: "DNS レコード",
        id: name,
        note: "もう使わない IP を指したまま。ほかの人がその IP を使うことがある",
      });
    }
  }

  return leftovers;
}

function main(): number {
  console.log(`${REGION} の残り物を確かめます（プロファイル：${PROFILE}）\n`);
  const leftovers = findLeftovers(runAwsCli);
  if (leftovers.length === 0) {
    console.log("残り物はありません。");
    return 0;
  }
  console.log(
    `残り物が ${leftovers.length} 件あります。docs/aws.md の「消す」を参照してください。\n`,
  );
  for (const leftover of leftovers) {
    console.log(`- ${leftover.kind}：${leftover.id}（${leftover.note}）`);
  }
  return 1;
}

// テストから import したときは動かさず、コマンドとして実行したときだけ動かす
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
