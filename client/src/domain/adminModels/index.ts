import type { Model } from '@/api';
import type { ModelParameter } from '@/modelParameters';

export type AdminModelConfig = Model & {
  route?: string;
  timeout_seconds?: number;
  max_output_tokens?: number;
  deleted?: boolean;
};

export type AdminModelCatalogEntry = {
  model_name: string;
  type: string;
  channels: string[];
  parameters?: { properties?: Record<string, ModelParameter> };
};
