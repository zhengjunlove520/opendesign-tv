import assert from 'node:assert/strict';
import test from 'node:test';
import { listMcpToolSchemas } from '../server/mcp/tools.ts';

export interface InputSchema {
  required?: string[];
  properties?: Record<string, InputSchema>;
  items?: InputSchema;
}

// A nested field is required only when its containing object is supplied.
export function requiredFields(schema: InputSchema, parent = ''): string[] {
  const prefix = parent ? parent + '.' : '';
  const fields = (schema.required ?? []).map((key) => prefix + key);
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    fields.push(...requiredFields(child, prefix + key));
  }
  if (schema.items) fields.push(...requiredFields(schema.items, parent + '[]'));
  return fields.sort();
}

export const interactiveTools = {
  opentv_interactive_create: ['mode', 'projectId'],
  opentv_interactive_export: ['format', 'projectId', 'storyId'],
  opentv_interactive_get: ['projectId', 'storyId'],
  opentv_interactive_import_canvas: ['projectId'],
  opentv_interactive_list: [],
  opentv_interactive_save: [
    'projectId', 'story', 'story.aspectRatio', 'story.cast[].id', 'story.cast[].name', 'story.createdAt', 'story.id', 'story.nodes',
    'story.nodes[].branchInteraction.actor.name', 'story.nodes[].branchInteraction.actor.startX',
    'story.nodes[].branchInteraction.actor.startY', 'story.nodes[].branchInteraction.dropTarget.xPct',
    'story.nodes[].branchInteraction.dropTarget.yPct', 'story.nodes[].branchInteraction.mode',
    'story.nodes[].branchInteraction.zones[].choiceId', 'story.nodes[].branchInteraction.zones[].xPct',
    'story.nodes[].branchInteraction.zones[].yPct',
    'story.nodes[].choiceTrigger.mode', 'story.nodes[].choices', 'story.nodes[].choices[].condition.clauses',
    'story.nodes[].choices[].condition.clauses[].op', 'story.nodes[].choices[].condition.clauses[].value',
    'story.nodes[].choices[].condition.clauses[].variableId', 'story.nodes[].choices[].condition.mode',
    'story.nodes[].choices[].effects[].op', 'story.nodes[].choices[].effects[].variableId',
    'story.nodes[].choices[].id', 'story.nodes[].choices[].label', 'story.nodes[].choices[].targetNodeId',
    'story.nodes[].code', 'story.nodes[].ending.id', 'story.nodes[].ending.kind', 'story.nodes[].ending.title',
    'story.nodes[].events', 'story.nodes[].events[].branches[].condition.clauses',
    'story.nodes[].events[].branches[].condition.clauses[].op',
    'story.nodes[].events[].branches[].condition.clauses[].value',
    'story.nodes[].events[].branches[].condition.clauses[].variableId',
    'story.nodes[].events[].branches[].condition.mode', 'story.nodes[].events[].branches[].effects[].op',
    'story.nodes[].events[].branches[].effects[].variableId', 'story.nodes[].events[].branches[].id',
    'story.nodes[].events[].branches[].targetNodeId', 'story.nodes[].events[].effects[].op',
    'story.nodes[].events[].effects[].variableId', 'story.nodes[].events[].hotspot.effects[].op',
    'story.nodes[].events[].hotspot.effects[].variableId', 'story.nodes[].events[].hotspot.heightPct',
    'story.nodes[].events[].hotspot.label', 'story.nodes[].events[].hotspot.widthPct',
    'story.nodes[].events[].hotspot.xPct', 'story.nodes[].events[].hotspot.yPct', 'story.nodes[].events[].id',
    'story.nodes[].events[].kind', 'story.nodes[].events[].qte.failEffects[].op',
    'story.nodes[].events[].qte.failEffects[].variableId', 'story.nodes[].events[].qte.failTargetNodeId',
    'story.nodes[].events[].qte.key', 'story.nodes[].events[].qte.prompt',
    'story.nodes[].events[].qte.requiredTaps', 'story.nodes[].events[].qte.successEffects[].op',
    'story.nodes[].events[].qte.successEffects[].variableId', 'story.nodes[].events[].qte.successTargetNodeId',
    'story.nodes[].events[].qte.windowMs', 'story.nodes[].events[].triggerAtMs',
    'story.nodes[].generation.stage', 'story.nodes[].generation.updatedAt', 'story.nodes[].id',
    'story.nodes[].media', 'story.nodes[].media.durationMs', 'story.nodes[].media.kind',
    'story.nodes[].media.previousMedia.durationMs', 'story.nodes[].media.previousMedia.kind',
    'story.nodes[].position', 'story.nodes[].position.x', 'story.nodes[].position.y', 'story.nodes[].role',
    'story.nodes[].subtitles[].endMs', 'story.nodes[].subtitles[].id', 'story.nodes[].subtitles[].startMs',
    'story.nodes[].subtitles[].text', 'story.nodes[].title', 'story.projectId', 'story.schemaVersion',
    'story.startNodeId', 'story.storyVersion', 'story.title', 'story.updatedAt', 'story.variables',
    'story.variables[].id', 'story.variables[].initialValue', 'story.variables[].name', 'story.variables[].type',
  ],
  opentv_interactive_simulate: ['projectId', 'steps[].type', 'storyId'],
  opentv_interactive_validate: ['projectId', 'storyId'],
};

// The HTTP and stdio suites also import this contract to check their full tool lists.
if (import.meta.main) {
  test('interactive MCP tools publish the expected required fields', () => {
    const tools = listMcpToolSchemas().filter(tool => tool.name.startsWith('opentv_interactive_'));
    assert.equal(tools.length, Object.keys(interactiveTools).length);
    assert.deepEqual(Object.fromEntries(tools.map(tool => [tool.name, requiredFields(tool.inputSchema)])), interactiveTools);
  });
}
