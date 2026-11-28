export function createUsage() {
  return {
    input: 24,
    output: 8,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 32,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function createAssistant(content, stopReason = 'stop', timestamp = 1794146400000) {
  return {
    role: 'assistant',
    content,
    api: 'openai-completions',
    provider: 'openai',
    model: 'synthetic-agent-model',
    usage: createUsage(),
    stopReason,
    timestamp,
  };
}

function user(content, senderId, senderName, senderUsername, timestamp) {
  return {
    role: 'user',
    content,
    timestamp,
    __openclaw: { senderId, senderName, senderUsername },
  };
}

function priorAssistant(label, timestamp) {
  return createAssistant([{ type: 'text', text: `PUBLISHED_PRIOR_ASSISTANT_${label}_SENTINEL` }], 'stop', timestamp);
}

export function createSnapshot(scopeKind) {
  if (scopeKind === 'personal') {
    return {
      systemPrompt: 'Synthetic Personal loop fixture; no external data access.',
      messages: [
        user('PERSONAL_PRIOR_USER_SENTINEL', 'personal-owner-1', 'Ari', 'ari_synthetic', 1794146400000),
        priorAssistant('PERSONAL', 1794146400001),
        user('CURRENT_TRIGGER_PERSONAL_SENTINEL: read the selected synthetic source.', 'personal-owner-1', 'Ari', 'ari_synthetic', 1794146400002),
      ],
    };
  }
  if (scopeKind === 'shared') {
    return {
      systemPrompt: 'Synthetic Shared loop fixture; both participants use the same read tool.',
      messages: [
        user('SHARED_PRIOR_A_SENTINEL', 'shared-participant-a', 'Ari', 'ari_shared', 1794146400010),
        priorAssistant('SHARED', 1794146400011),
        user('SHARED_PRIOR_B_SENTINEL', 'shared-participant-b', 'Bea', 'bea_shared', 1794146400012),
        user('CURRENT_TRIGGER_SHARED_SENTINEL: read the selected synthetic source.', 'shared-participant-b', 'Bea', 'bea_shared', 1794146400013),
      ],
    };
  }
  throw new Error(`Unknown synthetic scope kind: ${scopeKind}`);
}

export function createReadSourceCall(id, sourceId) {
  return createAssistant([{
    type: 'toolCall',
    id,
    name: 'read_source',
    arguments: sourceId === undefined ? {} : { sourceId },
  }], 'toolUse', 1794146400100);
}

export function createFinalAnswer(label) {
  return createAssistant([{ type: 'text', text: `FINAL_SYNTHETIC_ANSWER_${label}` }]);
}
