import { Logger } from '@nestjs/common';

export interface ChannelOutcome {
  channel: string;
  ok: boolean;
  detail?: string;
}

export interface ChannelReport {
  outcomes: Record<string, ChannelOutcome>;
  /** At least one channel succeeded — the alert reached the user somehow. */
  anyOk: boolean;
  /** Every channel succeeded. */
  allOk: boolean;
  failed: string[];
}

/**
 * Runs every delivery channel independently.
 *
 * A notification usually goes out on two or three channels (inbox row, push,
 * email). Each is isolated here: an FCM outage must not stop the inbox row being
 * written, and a dead database connection must not stop the email. Failures are
 * logged and returned as a per-channel report instead of throwing, so callers can
 * record exactly which leg failed and retry only what is worth retrying.
 *
 * Channels run concurrently — none of them depends on another's result — so a
 * slow provider cannot delay the rest of the fan-out.
 */
export async function runChannels(
  logger: Pick<Logger, 'log' | 'warn' | 'error'>,
  subject: string,
  channels: Record<string, () => Promise<unknown | void>>,
): Promise<ChannelReport> {
  const names = Object.keys(channels);
  const settled = await Promise.allSettled(
    names.map((name) =>
      Promise.resolve()
        .then(channels[name])
        .then((value) => ({ name, value })),
    ),
  );

  const outcomes: Record<string, ChannelOutcome> = {};
  const failed: string[] = [];

  settled.forEach((result, index) => {
    const name = names[index];
    if (result.status === 'rejected') {
      const detail = (result.reason as Error)?.message || String(result.reason);
      outcomes[name] = { channel: name, ok: false, detail };
      failed.push(name);
      logger.warn(`[${subject}] channel '${name}' failed: ${detail}`);
      return;
    }

    // A channel may report failure without throwing (a provider returning
    // {success:false}); treat that as a failure too so the report is honest.
    const value = result.value.value as { success?: boolean; message?: string; error?: string } | undefined;
    if (value && typeof value === 'object' && value.success === false) {
      const detail = String(value.error || value.message || 'channel reported failure');
      outcomes[name] = { channel: name, ok: false, detail };
      failed.push(name);
      logger.warn(`[${subject}] channel '${name}' rejected: ${detail}`);
      return;
    }

    outcomes[name] = { channel: name, ok: true, detail: value && typeof value === 'object' ? String(value.message ?? '') : '' };
  });

  const report: ChannelReport = {
    outcomes,
    anyOk: failed.length < names.length,
    allOk: failed.length === 0,
    failed,
  };

  if (failed.length && failed.length < names.length) {
    logger.warn(`[${subject}] partial delivery: delivered=[${names.filter((n) => !failed.includes(n)).join(',')}] failed=[${failed.join(',')}]`);
  } else if (!failed.length) {
    logger.log(`[${subject}] all channels delivered: ${names.join(',')}`);
  } else {
    logger.error(`[${subject}] every channel failed: ${names.join(',')}`);
  }

  return report;
}
