import { EventEmitter } from "node:events";

/**
 * In-process pub/sub for cross-cutting platform events. Consumers (e.g.
 * the SSE /events route) subscribe; producers (executor, judge, approval
 * service) publish via {@link PlatformEventBus.safeEmit}, which swallows
 * any handler exception so a subscriber bug can't take down the producer.
 *
 * The shape is intentionally narrow — three event types match Phase 5
 * slice 5.2. New event types should land alongside the consumer that
 * needs them; keep this list small.
 */
export type PlatformEventName =
  | "run.completed"
  | "verdict.rendered"
  | "approval.decided"
  | "campaign.started"
  | "campaign.paused"
  | "campaign.completed"
  | "campaign.aborted"
  | "attack_case.promoted"
  | "target.updated";

export interface RunCompletedPayload {
  runId: string;
  campaignId: string;
  status: string;
}

export interface VerdictRenderedPayload {
  runId: string;
  verdictId: string;
  classification: string;
}

export interface ApprovalDecidedPayload {
  findingId: string;
  decision: "approve" | "reject";
  status: string;
}

export interface CampaignLifecyclePayload {
  campaignId: string;
  status: string;
}

export interface AttackCasePromotedPayload {
  attackCaseId: string;
}

export interface TargetUpdatedPayload {
  targetId: string;
}

export interface PlatformEventPayloads {
  "run.completed": RunCompletedPayload;
  "verdict.rendered": VerdictRenderedPayload;
  "approval.decided": ApprovalDecidedPayload;
  "campaign.started": CampaignLifecyclePayload;
  "campaign.paused": CampaignLifecyclePayload;
  "campaign.completed": CampaignLifecyclePayload;
  "campaign.aborted": CampaignLifecyclePayload;
  "attack_case.promoted": AttackCasePromotedPayload;
  "target.updated": TargetUpdatedPayload;
}

class PlatformEventBus extends EventEmitter {
  constructor() {
    super();
    // Subscribers in tests / SSE clients can accumulate quickly; lift the
    // default 10-listener cap so we don't spam stderr in normal use.
    this.setMaxListeners(100);
  }

  override emit<E extends PlatformEventName>(
    event: E,
    payload: PlatformEventPayloads[E],
  ): boolean {
    return super.emit(event, payload);
  }

  /**
   * Emit but never throw. Producers (executor, approval service) call
   * this so a bus problem can't surface as a 500 on the request that
   * triggered the event.
   */
  safeEmit<E extends PlatformEventName>(
    event: E,
    payload: PlatformEventPayloads[E],
  ): void {
    try {
      this.emit(event, payload);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[eventBus] handler for ${event} threw: ${message}`);
    }
  }

  override on<E extends PlatformEventName>(
    event: E,
    listener: (payload: PlatformEventPayloads[E]) => void,
  ): this {
    return super.on(event, listener as (...args: unknown[]) => void);
  }

  override off<E extends PlatformEventName>(
    event: E,
    listener: (payload: PlatformEventPayloads[E]) => void,
  ): this {
    return super.off(event, listener as (...args: unknown[]) => void);
  }
}

export const eventBus = new PlatformEventBus();

export const PLATFORM_EVENT_NAMES: readonly PlatformEventName[] = [
  "run.completed",
  "verdict.rendered",
  "approval.decided",
  "campaign.started",
  "campaign.paused",
  "campaign.completed",
  "campaign.aborted",
  "attack_case.promoted",
  "target.updated",
];
