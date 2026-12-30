import { z } from 'zod';

export const ContainerPortSchema = z.object({
	ip: z.string().optional(),
	privatePort: z.number().int(),
	publicPort: z.number().int().optional(),
	type: z.string().default('tcp'),
});
export type ContainerPort = z.infer<typeof ContainerPortSchema>;

export const ContainerSummarySchema = z.object({
	id: z.string(),
	shortId: z.string(),
	name: z.string(),
	image: z.string(),
	imageId: z.string().optional(),
	command: z.string().optional(),
	state: z.string(),
	status: z.string(),
	createdAt: z.string(),
	ports: z.array(ContainerPortSchema).default([]),
	labels: z.record(z.string(), z.string()).default({}),
	networks: z.array(z.string()).default([]),
	projectId: z.string().optional(),
});
export type ContainerSummary = z.infer<typeof ContainerSummarySchema>;

export const ContainerStatsSchema = z.object({
	containerId: z.string(),
	cpuPercent: z.number().nonnegative(),
	memoryUsageBytes: z.number().nonnegative(),
	memoryLimitBytes: z.number().nonnegative(),
	memoryPercent: z.number().nonnegative(),
	networkRxBytes: z.number().nonnegative(),
	networkTxBytes: z.number().nonnegative(),
	blockReadBytes: z.number().nonnegative(),
	blockWriteBytes: z.number().nonnegative(),
	pids: z.number().int().nonnegative().default(0),
	timestamp: z.string(),
});
export type ContainerStats = z.infer<typeof ContainerStatsSchema>;

export const ImageSummarySchema = z.object({
	id: z.string(),
	shortId: z.string(),
	repoTags: z.array(z.string()),
	sizeBytes: z.number().nonnegative(),
	createdAt: z.string(),
	containers: z.number().int().optional(),
});
export type ImageSummary = z.infer<typeof ImageSummarySchema>;

export const VolumeSummarySchema = z.object({
	name: z.string(),
	driver: z.string(),
	mountpoint: z.string(),
	createdAt: z.string().optional(),
	labels: z.record(z.string(), z.string()).default({}),
	scope: z.string().optional(),
});
export type VolumeSummary = z.infer<typeof VolumeSummarySchema>;

export const NetworkSummarySchema = z.object({
	id: z.string(),
	shortId: z.string(),
	name: z.string(),
	driver: z.string(),
	scope: z.string(),
	internal: z.boolean().default(false),
	attachable: z.boolean().default(false),
	containersCount: z.number().int().nonnegative().default(0),
	subnet: z.string().optional(),
});
export type NetworkSummary = z.infer<typeof NetworkSummarySchema>;

export const DockerHostInfoSchema = z.object({
	connected: z.boolean(),
	error: z.string().optional(),
	dockerVersion: z.string().optional(),
	apiVersion: z.string().optional(),
	operatingSystem: z.string().optional(),
	architecture: z.string().optional(),
	cpus: z.number().int().nonnegative().optional(),
	memoryTotalBytes: z.number().nonnegative().optional(),
	containersTotal: z.number().int().nonnegative().default(0),
	containersRunning: z.number().int().nonnegative().default(0),
	containersPaused: z.number().int().nonnegative().default(0),
	containersStopped: z.number().int().nonnegative().default(0),
	imagesCount: z.number().int().nonnegative().default(0),
	socketPath: z.string().optional(),
});
export type DockerHostInfo = z.infer<typeof DockerHostInfoSchema>;

export const ContainerLifecycleKindSchema = z.enum(['start', 'restart', 'exit', 'crash', 'oom', 'stop']);
export type ContainerLifecycleKind = z.infer<typeof ContainerLifecycleKindSchema>;

export const ContainerLogEventSchema = z.object({
	kind: ContainerLifecycleKindSchema,
	exitCode: z.number().int().optional(),
	oomKilled: z.boolean().optional(),
	restarting: z.boolean().optional(),
	execDurationSec: z.number().optional(),
});
export type ContainerLogEvent = z.infer<typeof ContainerLogEventSchema>;

export const ContainerLogChunkSchema = z.object({
	stream: z.enum(['stdout', 'stderr', 'system']),
	line: z.string(),
	timestamp: z.string(),
	event: ContainerLogEventSchema.optional(),
});
export type ContainerLogChunk = z.infer<typeof ContainerLogChunkSchema>;
