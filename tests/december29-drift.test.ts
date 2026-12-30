import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

import type { DriftSummary } from '../tools/producer-compat/runtime.ts'
import { assertNoProducerDrift, NativeDriftError } from '../tools/producer-compat/runtime.ts'

const DEEPSEEK_HEADER = '["request/header",null,null,null,null,null,null,null]:'
const DEEPSEEK_REMOVED_FIELDS = [
  '$.data.header.tools[].parameters.properties.args.additionalProperties:boolean',
  '$.data.header.tools[].parameters.properties.args.description:string',
  '$.data.header.tools[].parameters.properties.args.type:string',
  '$.data.header.tools[].parameters.properties.args:object',
  '$.data.header.tools[].parameters.properties.meta.additionalProperties:boolean',
  '$.data.header.tools[].parameters.properties.meta.description:string',
  '$.data.header.tools[].parameters.properties.meta.properties.description.description:string',
  '$.data.header.tools[].parameters.properties.meta.properties.description.type:string',
  '$.data.header.tools[].parameters.properties.meta.properties.description:object',
  '$.data.header.tools[].parameters.properties.meta.properties.name.description:string',
  '$.data.header.tools[].parameters.properties.meta.properties.name.type:string',
  '$.data.header.tools[].parameters.properties.meta.properties.name:object',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.description:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.additionalProperties:boolean',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.detail.description:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.detail.type:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.detail:object',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.model.description:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.model.type:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.model:object',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.provider.description:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.provider.type:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.provider:object',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.title.description:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.title.type:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties.title:object',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.properties:object',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.required:array',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.required[]:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items.type:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.items:object',
  '$.data.header.tools[].parameters.properties.meta.properties.phases.type:string',
  '$.data.header.tools[].parameters.properties.meta.properties.phases:object',
  '$.data.header.tools[].parameters.properties.meta.properties.whenToUse.description:string',
  '$.data.header.tools[].parameters.properties.meta.properties.whenToUse.type:string',
  '$.data.header.tools[].parameters.properties.meta.properties.whenToUse:object',
  '$.data.header.tools[].parameters.properties.meta.properties:object',
  '$.data.header.tools[].parameters.properties.meta.required:array',
  '$.data.header.tools[].parameters.properties.meta.required[]:string',
  '$.data.header.tools[].parameters.properties.meta.type:string',
  '$.data.header.tools[].parameters.properties.meta:object',
  '$.data.header.tools[].parameters.properties.script.description:string',
  '$.data.header.tools[].parameters.properties.script.type:string',
  '$.data.header.tools[].parameters.properties.script:object',
] as const

interface DriftCase {
  provider: string
  addedFieldPaths: readonly string[]
  addedGroupedPaths: readonly string[]
  removedFieldPaths: readonly string[]
  removedGroupedPaths: readonly string[]
  wrongTypePath: string
  wrongKindPath: string
}

const cases: readonly DriftCase[] = [
  {
    provider: 'acp-latest',
    addedFieldPaths: [
      '$.params.update._meta.modelChannel.at:number',
      '$.params.update._meta.modelChannel.channelKey:string',
      '$.params.update._meta.modelChannel.executionId:string',
      '$.params.update._meta.modelChannel.success:boolean',
      '$.params.update._meta.modelChannel.ttftMs:number',
      '$.params.update._meta.modelChannel:object',
      '$.result.configOptions[].options[]._meta.channelKey:string',
      '$.result.configOptions[].options[]._meta:object',
      '$.result.models.availableModels[]._meta.channelKey:string',
    ],
    addedGroupedPaths: [
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.jsonrpc:string',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.method:string',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.params.sessionId:string',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.params.update._meta.modelChannel.at:number',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.params.update._meta.modelChannel.channelKey:string',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.params.update._meta.modelChannel.executionId:string',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.params.update._meta.modelChannel.success:boolean',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.params.update._meta.modelChannel.ttftMs:number',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.params.update._meta.modelChannel:object',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.params.update._meta:object',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.params.update.sessionUpdate:string',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.params.update:object',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$.params:object',
      '["session/update",null,null,"session_info_update",null,null,null,null]:$:object',
      '["state",null,null,null,null,null,null,null]:$.result.configOptions[].options[]._meta.channelKey:string',
      '["state",null,null,null,null,null,null,null]:$.result.configOptions[].options[]._meta:object',
      '["state",null,null,null,null,null,null,null]:$.result.models.availableModels[]._meta.channelKey:string',
    ],
    removedFieldPaths: [],
    removedGroupedPaths: [],
    wrongTypePath: '["state",null,null,null,null,null,null,null]:$.result.models.availableModels[]._meta.channelKey:number',
    wrongKindPath: '["initialize",null,null,null,null,null,null,null]:$.result.models.availableModels[]._meta.channelKey:string',
  },
  {
    provider: 'deepseek-latest',
    addedFieldPaths: [],
    addedGroupedPaths: [],
    removedFieldPaths: DEEPSEEK_REMOVED_FIELDS,
    removedGroupedPaths: DEEPSEEK_REMOVED_FIELDS.map(path => `${DEEPSEEK_HEADER}${path}`),
    wrongTypePath: `${DEEPSEEK_HEADER}$.data.header.tools[].parameters.properties.script.type:number`,
    wrongKindPath: '["request/context",null,null,null,null,null,null,null]:$.data.header.tools[].parameters.properties.script:object',
  },
  {
    provider: 'hermes-latest',
    addedFieldPaths: [
      '$.compression_count:number',
      '$.display_metadata:string',
      '$.turn_started_at:null',
    ],
    addedGroupedPaths: [
      '["state",null,null,null,null,null,null,null]:$.compression_count:number',
      '["state",null,null,null,null,null,null,null]:$.turn_started_at:null',
      '["user",null,null,null,null,null,null,null]:$.display_metadata:string',
    ],
    removedFieldPaths: [],
    removedGroupedPaths: [
      '["user",null,null,null,null,null,null,null]:$.display_metadata:null',
    ],
    wrongTypePath: '["state",null,null,null,null,null,null,null]:$.compression_count:string',
    wrongKindPath: '["assistant",null,null,null,null,null,null,null]:$.display_metadata:string',
  },
  {
    provider: 'kimi-latest',
    addedFieldPaths: [
      '$.lastPrompt:string',
      '$.title:string',
      '$.titleKind:string',
      '$.tools[].parameters.properties.timeout.minimum:number',
    ],
    addedGroupedPaths: [
      '["llm.tools_snapshot",null]:$.tools[].parameters.properties.timeout.minimum:number',
      '["state",null]:$.lastPrompt:string',
      '["state",null]:$.title:string',
      '["state",null]:$.titleKind:string',
      '["tool_select.initialized",null]:$.tools[].parameters.properties.timeout.minimum:number',
      '["tools.settled",null]:$.tools[].parameters.properties.timeout.minimum:number',
    ],
    removedFieldPaths: [],
    removedGroupedPaths: [],
    wrongTypePath: '["state",null]:$.titleKind:number',
    wrongKindPath: '["turn.ended",null]:$.titleKind:string',
  },
  {
    provider: 'openclaw-latest',
    addedFieldPaths: [
      '$.decoded.data.permissionNotice:string',
    ],
    addedGroupedPaths: [
      '["state",null,null,null,null,null,"custom",null]:$.decoded.data.permissionNotice:string',
    ],
    removedFieldPaths: [],
    removedGroupedPaths: [],
    wrongTypePath: '["state",null,null,null,null,null,"custom",null]:$.decoded.data.permissionNotice:number',
    wrongKindPath: '["state",null,null,null,null,null,"message",null]:$.decoded.data.permissionNotice:string',
  },
]

for (const entry of cases) {
  await test(`December 29 ${entry.provider} reviewed native drift remains narrow`, async () => {
    const baseline = JSON.parse(await readFile(new URL(`../tools/producer-compat/baselines/${entry.provider}.json`, import.meta.url), 'utf8')) as DriftSummary
    const actual: DriftSummary = {
      ...baseline,
      fieldPaths: [
        ...baseline.fieldPaths.filter(path => !entry.removedFieldPaths.includes(path)),
        ...entry.addedFieldPaths,
      ],
      groupedFieldPaths: [
        ...baseline.groupedFieldPaths!.filter(path => !entry.removedGroupedPaths.includes(path)),
        ...entry.addedGroupedPaths,
      ],
    }

    assertNoProducerDrift(baseline, baseline)
    assertNoProducerDrift(actual, baseline)

    for (const bad of [entry.wrongTypePath, entry.wrongKindPath, '["future",null]:$.future:string']) {
      assert.throws(() => assertNoProducerDrift({
        ...actual,
        groupedFieldPaths: [...actual.groupedFieldPaths!, bad],
      }, baseline), NativeDriftError, bad)
    }

    const required = baseline.groupedFieldPaths!.find(path => !(baseline.optionalGroupedFieldPaths ?? []).includes(path))!
    assert.throws(() => assertNoProducerDrift({
      ...actual,
      groupedFieldPaths: actual.groupedFieldPaths!.filter(path => path !== required),
    }, baseline), NativeDriftError, required)
  })
}
