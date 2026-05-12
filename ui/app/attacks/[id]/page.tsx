"use client";

import { use } from "react";
import { AttackDetailBody } from "./AttackDetailBody";

export default function AttackDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return <AttackDetailBody id={id} />;
}
