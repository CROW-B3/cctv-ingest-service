import { z } from 'zod/v4';

export const frameMetaSchema = z.object({
  store_id: z.string().min(1),
  camera_id: z.string().min(1),
  bucket_sec: z.number().int().positive(),
  quality: z.enum(['low', 'high']),
});

export type FrameMeta = z.infer<typeof frameMetaSchema>;
