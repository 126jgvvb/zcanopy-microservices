import { runChannels } from '../channel-runner';

const silent = { log: () => {}, warn: () => {}, error: () => {} };

describe('channel isolation', () => {
  it('runs every channel even when an earlier one throws', async () => {
    const inbox = jest.fn(async () => {
      throw new Error('db down');
    });
    const push = jest.fn(async () => ({ success: true, message: 'sent' }));
    const email = jest.fn(async () => ({ success: true, message: 'queued' }));

    const report = await runChannels(silent as never, 'alert-1', { inbox, push, email });

    expect(inbox).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledTimes(1);
    expect(email).toHaveBeenCalledTimes(1);
    expect(report.outcomes.inbox.ok).toBe(false);
    expect(report.outcomes.push.ok).toBe(true);
    expect(report.outcomes.email.ok).toBe(true);
    expect(report.failed).toEqual(['inbox']);
    expect(report.anyOk).toBe(true);
    expect(report.allOk).toBe(false);
  });

  it('keeps later channels alive when the first never returns a promise', async () => {
    const syncThrow = jest.fn(() => {
      throw new Error('programming error');
    });
    const second = jest.fn(async () => 'ok');

    const report = await runChannels(silent as never, 'alert-2', { first: syncThrow, second });

    expect(second).toHaveBeenCalled();
    expect(report.outcomes.first.ok).toBe(false);
    expect(report.outcomes.second.ok).toBe(true);
  });

  it('treats a channel reporting {success:false} as failed without throwing', async () => {
    const report = await runChannels(silent as never, 'alert-3', {
      push: async () => ({ success: false, message: 'no active push tokens' }),
      email: async () => ({ success: true, message: 'queued' }),
    });

    expect(report.outcomes.push.ok).toBe(false);
    expect(report.outcomes.push.detail).toBe('no active push tokens');
    expect(report.anyOk).toBe(true);
    expect(report.failed).toEqual(['push']);
  });

  it('reports total failure when nothing lands', async () => {
    const report = await runChannels(silent as never, 'alert-4', {
      push: async () => {
        throw new Error('redis offline');
      },
      email: async () => ({ success: false, error: 'no provider key' }),
    });

    expect(report.anyOk).toBe(false);
    expect(report.allOk).toBe(false);
    expect(report.failed.sort()).toEqual(['email', 'push']);
  });

  it('accepts channels that resolve void as success', async () => {
    const report = await runChannels(silent as never, 'alert-5', {
      publish: async () => undefined,
    });

    expect(report.outcomes.publish.ok).toBe(true);
    expect(report.allOk).toBe(true);
  });

  it('does not let a slow channel hold up the others', async () => {
    const order: string[] = [];
    const slow = () =>
      new Promise((resolve) =>
        setTimeout(() => {
          order.push('slow');
          resolve({ success: true });
        }, 40),
      );
    const fast = async () => {
      order.push('fast');
      return { success: true };
    };

    await runChannels(silent as never, 'alert-6', { slow, fast });
    expect(order).toEqual(['fast', 'slow']);
  });
});
