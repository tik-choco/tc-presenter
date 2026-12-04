// Shared storage and resolution belong to mistai; migrate before callers read.
export * from '@tik-choco/mistai/llm-config'
import { loadLlmConfig as loadShared, migrateSharedLlmConfig, resolveModel, saveLlmConfig, type ModelRefV1, type SharedLlmConfigV1 } from '@tik-choco/mistai/llm-config'
export function loadLlmConfig() {
  const config = loadShared()
  if (config && migrateSharedLlmConfig(config).changed) saveLlmConfig(config)
  return config
}

export function needsGenerationModel(
  config: SharedLlmConfigV1,
  planningRef?: ModelRefV1 | null,
  slideRef?: ModelRefV1 | null,
): boolean {
  return !resolveModel(config, planningRef ?? undefined) || !resolveModel(config, slideRef ?? undefined)
}
