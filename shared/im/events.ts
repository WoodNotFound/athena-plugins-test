import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { ChannelContext, InboundEvent } from "@phi-ai/athena-plugin-sdk/im-channel";

/** Where a bot writes: a plugin gives its `api.log`. */
export type ImLog = Pick<AthenaPluginApi["log"], "debug" | "warn">;

/** What a log may say of an error: its message can quote what was written. */
const nameOf = (error: unknown) => (error instanceof Error ? error.name : typeof error);

/** Gives Athena an event. One it cannot handle does not end the connection. */
export async function handOver(
  { bot, handle }: Pick<ChannelContext, "handle"> & { bot: { id: string } },
  event: InboundEvent,
  log?: ImLog,
): Promise<void> {
  try {
    await handle(event);
  } catch (error) {
    log?.warn("a message was not handled", {
      botId: bot.id,
      error: nameOf(error),
    });
  }
}

/** A bot's loop ended on an error nobody expected. */
export function stoppedBy(error: unknown, botId: string, log?: ImLog): void {
  log?.warn("a bot stopped", {
    botId,
    error: error instanceof Error ? error.message : String(error),
  });
}
