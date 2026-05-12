"use client";

import { use } from "react";
import { FindingDetailBody } from "./FindingDetailBody";

export default function FindingDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return <FindingDetailBody id={id} />;
}
