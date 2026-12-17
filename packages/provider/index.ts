import { createProvider } from './client';
export type { PreparedRequest } from './client';

export const { listModels, prepareRequest, submit } = createProvider(11434);
