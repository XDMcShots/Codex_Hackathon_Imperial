function entry(id, seq, type, fields = {}) {
  return {
    id,
    parentId: null,
    timestamp: `2026-11-08T12:00:${String(seq % 60).padStart(2, '0')}.000Z`,
    seq,
    type,
    ...fields,
  };
}

function user(content, timestamp, senderId, senderName, senderUsername, extra = {}) {
  return {
    role: 'user',
    content,
    timestamp,
    __openclaw: { senderId, senderName, senderUsername },
    ...extra,
  };
}

function assistant(content, timestamp) {
  return {
    role: 'assistant',
    content,
    api: 'openai-completions',
    provider: 'openai',
    model: 'synthetic-model',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp,
  };
}

export function createFixtures() {
  const uncompressed = [
    entry('personal-human-1', 1, 'message', {
      message: user('Give me two approaches.', 1794139200001, 'participant-a', 'Ari', 'ari_a'),
    }),
    entry('personal-assistant-1', 2, 'message', {
      message: assistant([{ type: 'text', text: 'First approach; second approach.' }], 1794139200002),
    }),
    entry('personal-trigger-2', 3, 'message', {
      message: user('Use the second approach.', 1794139200003, 'participant-a', 'Ari', 'ari_a'),
    }),
  ];

  const toolCall = assistant([
    {
      type: 'toolCall',
      id: 'synthetic-search-call-1',
      name: 'search_history',
      arguments: { query: 'fictional' },
    },
  ], 1794139200006);
  toolCall.stopReason = 'toolUse';

  const compacted = [
    entry('old-human-1', 1, 'message', {
      message: user('Old fictional history to summarize.', 1794139200001, 'participant-a', 'Ari', 'ari_a'),
    }),
    entry('old-assistant-1', 2, 'message', {
      message: assistant([{ type: 'text', text: 'Old fictional assistant response.' }], 1794139200002),
    }),
    entry('retained-tool-call', 6, 'message', { message: toolCall }),
    entry('retained-tool-result', 7, 'message', {
      message: {
        role: 'toolResult',
        toolCallId: 'synthetic-search-call-1',
        toolName: 'search_history',
        content: [{ type: 'text', text: 'Synthetic result only.' }],
        isError: false,
        timestamp: 1794139200007,
      },
    }),
    entry('display-only-after-tail-start', 8, 'message', {
      message: user('DISPLAY_ONLY_SENTINEL', 1794139200008, 'participant-b', 'Bea', 'bea_b', {
        excludeFromContext: true,
      }),
    }),
    entry('compaction-1', 9, 'compaction', {
      firstKeptEntryId: 'retained-tool-call',
      summary: 'SUMMARY_SENTINEL: old fictional history summary.',
      tokensBefore: 80,
    }),
    entry('shared-trigger-b', 10, 'message', {
      message: user('Current shared trigger.', 1794139200010, 'participant-b', 'Bea', 'bea_b'),
    }),
    entry('shared-after-trigger-a', 11, 'message', {
      message: user('Later human entry within the read watermark.', 1794139200011, 'participant-a', 'Ari', 'ari_a'),
    }),
  ];

  const personalScope = [
    entry('personal-scope-a-1', 1, 'message', {
      message: user('Personal-only fictional fact.', 1794139200101, 'participant-a', 'Ari', 'ari_a'),
    }),
    entry('personal-scope-a-trigger', 2, 'message', {
      message: user('Personal follow-up.', 1794139200102, 'participant-a', 'Ari', 'ari_a'),
    }),
  ];

  const sharedScope = [
    entry('shared-scope-a-1', 1, 'message', {
      message: user('Shared statement from A.', 1794139200201, 'participant-a', 'Ari', 'ari_a'),
    }),
    entry('shared-scope-b-1', 2, 'message', {
      message: user('Shared statement from B.', 1794139200202, 'participant-b', 'Bea', 'bea_b'),
    }),
    entry('shared-scope-b-trigger', 3, 'message', {
      message: user('Shared trigger from B.', 1794139200203, 'participant-b', 'Bea', 'bea_b'),
    }),
  ];

  const postWithdrawalRaw = [
    entry('still-eligible-source-6', 6, 'message', {
      message: user('Still eligible source after withdrawal.', 1794139200306, 'participant-a', 'Ari', 'ari_a'),
    }),
    entry('post-withdrawal-trigger-8', 8, 'message', {
      message: user('Trigger after withdrawal.', 1794139200308, 'participant-a', 'Ari', 'ari_a'),
    }),
  ];

  const checkpoint = {
    id: 'shared-checkpoint-7',
    revision: 7,
    scopeId: 'shared-thread-1',
    epoch: 4,
    eligibilityRevision: 'eligible-sources-v3',
    throughSeq: 5,
    summary: 'SUMMARY_SENTINEL: old fictional history summary.',
    firstKeptEntryId: 'retained-tool-call',
  };
  const currentScope = {
    scopeId: 'shared-thread-1',
    epoch: 4,
    eligibilityRevision: 'eligible-sources-v3',
    readThroughSeq: 11,
    triggerId: 'shared-trigger-b',
  };
  const withdrawnCheckpoint = {
    ...checkpoint,
    summary: 'WITHDRAWN_CHECKPOINT_SENTINEL: derived from a withdrawn source.',
  };

  return {
    uncompressed,
    compacted,
    personalScope,
    sharedScope,
    postWithdrawalRaw,
    appBoundary: { checkpoint, currentScope, withdrawnCheckpoint },
  };
}

export function cloneFixture(value) {
  return structuredClone(value);
}
