import { RunDetailBody } from "./RunDetailBody";

export default async function RunDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <RunDetailBody id={id} />;
}
