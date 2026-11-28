function entry(id, index, type, fields = {}) {
  return {
    id,
    parentId: index === 0 ? null : `entry-${index - 1}`,
    timestamp: `2026-11-08T13:00:${String(index).padStart(2, '0')}.000Z`,
    type,
    ...fields,
  };
}

function messageEntry(id, index, message) {
  return entry(id, index, 'message', { message });
}

function user(content, timestamp) {
  return {
    role: 'user',
    content,
    timestamp,
    __openclaw: { senderId: 'synthetic-human-1', senderName: 'Synthetic Human', senderUsername: 'synthetic' },
  };
}

function assistantText(content, timestamp, stopReason = 'stop') {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: content }],
    api: 'openai-completions',
    provider: 'openai',
    model: 'synthetic-summary-model',
    usage: usage(),
    stopReason,
    timestamp,
  };
}

export function usage() {
  return {
    input: 11,
    output: 7,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 18,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function summaryResponse(text, stopReason = 'stop', timestamp = 1794142800000) {
  return assistantText(text, timestamp, stopReason);
}

export function createCompactionFixture() {
  const toolCallId = 'synthetic-read-source-call-1';
  const toolCall = {
    role: 'assistant',
    content: [{
      type: 'toolCall',
      id: toolCallId,
      name: 'read_source',
      arguments: { sourceId: 'synthetic-source-1' },
    }],
    api: 'openai-completions',
    provider: 'openai',
    model: 'synthetic-agent-model',
    usage: usage(),
    stopReason: 'toolUse',
    timestamp: 1794142800004,
  };
  const entries = [
    messageEntry('old-user-1', 0, user(`OLD_HISTORY_SENTINEL: ${'fictional earlier notes '.repeat(80)}`, 1794142800000)),
    messageEntry('old-assistant-1', 1, assistantText(`OLD_ASSISTANT_SENTINEL: ${'earlier response '.repeat(25)}`, 1794142800001)),
    messageEntry('old-user-2', 2, user('OLDER_TURN_SENTINEL: preserve the fictional design choice.', 1794142800002)),
    messageEntry('tool-call-1', 3, toolCall),
    messageEntry('tool-result-1', 4, {
      role: 'toolResult',
      toolCallId,
      toolName: 'read_source',
      content: [{ type: 'text', text: 'SYNTHETIC_TOOL_RESULT_SENTINEL: source is available.' }],
      isError: false,
      timestamp: 1794142800005,
    }),
    messageEntry('trigger-1', 5, user('CURRENT_TRIGGER_SENTINEL: summarize the selected source.', 1794142800006)),
  ];
  for (let index = 1; index < entries.length; index += 1) {
    entries[index].parentId = entries[index - 1].id;
  }
  return {
    entries,
    triggerId: 'trigger-1',
    toolCallId,
    settings: { enabled: true, reserveTokens: 1200, keepRecentTokens: 60 },
    model: {
      id: 'synthetic-summary-model',
      name: 'Synthetic Summary Model',
      api: 'openai-completions',
      provider: 'openai',
      baseUrl: 'https://synthetic.invalid',
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 4_096,
    },
  };
}

export function createCompactionEntry(result, index, firstKeptEntryId, parentId) {
  return entry(`compaction-${index}`, index, 'compaction', {
    parentId,
    summary: result.summary,
    firstKeptEntryId,
    tokensBefore: result.tokensBefore,
    details: result.details,
  });
}

export function createSecondCycleEntries(entries, firstResult) {
  const firstCompaction = createCompactionEntry(
    firstResult,
    entries.length,
    firstResult.firstKeptEntryId,
    entries.at(-1).id,
  );
  const reply = messageEntry('assistant-after-trigger-1', entries.length + 1, assistantText(
    'SYNTHETIC_ASSISTANT_REPLY_SENTINEL: selected source noted.',
    1794142800010,
  ));
  reply.parentId = firstCompaction.id;
  const nextTrigger = messageEntry('trigger-2', entries.length + 2, user(
    'SECOND_TRIGGER_SENTINEL: add one more fictional detail.',
    1794142800011,
  ));
  nextTrigger.parentId = reply.id;
  return [...entries, firstCompaction, reply, nextTrigger];
}

export function createSplitPreparation(preparation) {
  return {
    ...preparation,
    isSplitTurn: true,
    turnPrefixMessages: [
      user('SPLIT_TURN_PREFIX_SOURCE_SENTINEL: early request wording.', 1794142800100),
      assistantText('SPLIT_TURN_PREFIX_PROGRESS_SENTINEL: early synthetic progress.', 1794142800101),
    ],
  };
}
