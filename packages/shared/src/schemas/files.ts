import { z } from 'zod';

export const FileRootSchema = z.object({
	id: z.string(),
	label: z.string(),
	kind: z.enum(['project', 'mount']),
	projectId: z.string().optional(),
});
export type FileRoot = z.infer<typeof FileRootSchema>;

export const FileEntrySchema = z.object({
	name: z.string(),
	path: z.string(),
	kind: z.enum(['file', 'directory', 'symlink']),
	sizeBytes: z.number().nonnegative(),
	modifiedAt: z.string(),
	isBinary: z.boolean().optional(),
});
export type FileEntry = z.infer<typeof FileEntrySchema>;

export const FileListResponseSchema = z.object({
	rootId: z.string(),
	path: z.string(),
	entries: z.array(FileEntrySchema),
});
export type FileListResponse = z.infer<typeof FileListResponseSchema>;

export const FileContentResponseSchema = z.object({
	rootId: z.string(),
	path: z.string(),
	name: z.string(),
	sizeBytes: z.number().nonnegative(),
	modifiedAt: z.string(),
	isBinary: z.boolean(),
	content: z.string().nullable(),
});
export type FileContentResponse = z.infer<typeof FileContentResponseSchema>;

export const WriteFileInputSchema = z.object({
	rootId: z.string().min(1),
	path: z.string().min(1),
	content: z.string().max(2 * 1024 * 1024),
});
export type WriteFileInput = z.infer<typeof WriteFileInputSchema>;

export const CreateDirInputSchema = z.object({
	rootId: z.string().min(1),
	path: z.string().min(1),
});
export type CreateDirInput = z.infer<typeof CreateDirInputSchema>;

export const RenameFileInputSchema = z.object({
	rootId: z.string().min(1),
	fromPath: z.string().min(1),
	toPath: z.string().min(1),
});
export type RenameFileInput = z.infer<typeof RenameFileInputSchema>;
