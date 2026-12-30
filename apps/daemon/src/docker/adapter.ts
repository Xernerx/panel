import type {
	ContainerLogChunk,
	ContainerStats,
	ContainerSummary,
	DockerHostInfo,
	FileEntry,
	ImageSummary,
	NetworkSummary,
	ProjectPortMapping,
	ProjectVolumeMount,
	VolumeSummary,
} from '@xernerx/panel-shared';

export interface CreateContainerOptions {
	name: string;
	image: string;
	command?: string[];
	env?: Record<string, string>;
	ports?: ProjectPortMapping[];
	volumes?: ProjectVolumeMount[];
	labels?: Record<string, string>;
	restartPolicy?: 'no' | 'always' | 'unless-stopped' | 'on-failure';
	networkName?: string;
	networkAliases?: string[];
	extraHosts?: string[];
}

export interface StreamHandle {
	close: () => void;
}

export interface DockerAdapter {
	getHostInfo(): Promise<DockerHostInfo>;
	listContainers(all?: boolean): Promise<ContainerSummary[]>;
	inspectContainer(id: string, options?: { size?: boolean }): Promise<Record<string, unknown>>;
	startContainer(id: string): Promise<void>;
	stopContainer(id: string, timeoutSeconds?: number): Promise<void>;
	restartContainer(id: string, timeoutSeconds?: number): Promise<void>;
	killContainer(id: string): Promise<void>;
	removeContainer(id: string, force?: boolean): Promise<void>;
	renameContainer(id: string, newName: string): Promise<void>;
	updateContainerRestartPolicy(id: string, restartPolicy: 'no' | 'always' | 'unless-stopped' | 'on-failure'): Promise<void>;
	createAndStartContainer(options: CreateContainerOptions): Promise<{ id: string }>;
	getContainerLogs(id: string, options?: { tail?: number; timestamps?: boolean }): Promise<ContainerLogChunk[]>;
	streamContainerLogs(
		id: string,
		options: { tail?: number; timestamps?: boolean },
		onChunk: (chunk: ContainerLogChunk) => void,
		onEnd: (error?: string) => void
	): Promise<StreamHandle>;
	getContainerStats(id: string): Promise<ContainerStats>;
	streamContainerStats(id: string, onStats: (stats: ContainerStats) => void, onEnd: (error?: string) => void): Promise<StreamHandle>;
	listImages(): Promise<ImageSummary[]>;
	pullImage(imageRef: string): Promise<void>;
	removeImage(id: string, force?: boolean): Promise<void>;
	pruneImages(): Promise<{ spaceReclaimedBytes: number; deletedCount: number }>;
	listVolumes(): Promise<VolumeSummary[]>;
	createVolume(name: string, labels?: Record<string, string>): Promise<VolumeSummary>;
	removeVolume(name: string, force?: boolean): Promise<void>;
	pruneVolumes(): Promise<{ spaceReclaimedBytes: number; deletedCount: number }>;
	listNetworks(): Promise<NetworkSummary[]>;
	ensureNetwork(name: string, labels?: Record<string, string>): Promise<NetworkSummary>;
	connectContainerToNetwork(networkName: string, containerId: string, aliases?: string[]): Promise<void>;
	disconnectContainerFromNetwork(networkName: string, containerId: string): Promise<void>;
	removeNetwork(id: string): Promise<void>;
	listContainerFiles(containerId: string, dirPath: string): Promise<FileEntry[]>;
	readContainerFile(containerId: string, filePath: string): Promise<{ buffer: Buffer; sizeBytes: number }>;
	writeContainerFile(containerId: string, filePath: string, content: Buffer): Promise<void>;
	createContainerDir(containerId: string, dirPath: string): Promise<void>;
	renameContainerPath(containerId: string, fromPath: string, toPath: string): Promise<void>;
	deleteContainerPath(containerId: string, targetPath: string): Promise<void>;
	putContainerArchive(containerId: string, targetDir: string, tarBuffer: Buffer): Promise<void>;
	getContainerArchive(containerId: string, targetPath: string): Promise<Buffer>;
}

/**
 * Demuxes Docker's 8-byte multiplexed log stream framing (`[streamType,0,0,0,sizeBE32]`)
 * and falls back gracefully to raw UTF-8 lines when the container ran with `Tty: true`.
 */
export function demuxDockerLogBuffer(buf: Buffer): Array<{ stream: 'stdout' | 'stderr'; text: string }> {
	if (buf.length === 0) return [];
	const out: Array<{ stream: 'stdout' | 'stderr'; text: string }> = [];
	let offset = 0;
	let parsedFrames = 0;

	while (offset + 8 <= buf.length) {
		const streamType = buf[offset];
		const zero1 = buf[offset + 1];
		const zero2 = buf[offset + 2];
		const zero3 = buf[offset + 3];
		const payloadLen = buf.readUInt32BE(offset + 4);

		if ((streamType === 1 || streamType === 2 || streamType === 0) && zero1 === 0 && zero2 === 0 && zero3 === 0 && offset + 8 + payloadLen <= buf.length) {
			const text = buf.subarray(offset + 8, offset + 8 + payloadLen).toString('utf8');
			out.push({ stream: streamType === 2 ? 'stderr' : 'stdout', text });
			offset += 8 + payloadLen;
			parsedFrames += 1;
		} else {
			break;
		}
	}

	if (parsedFrames === 0) {
		return [{ stream: 'stdout', text: buf.toString('utf8') }];
	}
	if (offset < buf.length) {
		out.push({ stream: 'stdout', text: buf.subarray(offset).toString('utf8') });
	}
	return out;
}

export function splitLogLines(chunks: Array<{ stream: 'stdout' | 'stderr'; text: string }>): ContainerLogChunk[] {
	const result: ContainerLogChunk[] = [];
	for (const item of chunks) {
		const lines = item.text.replace(/\r\n/g, '\n').split('\n');
		for (const line of lines) {
			if (!line) continue;
			const tsMatch = line.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(.*)$/);
			if (tsMatch) {
				result.push({
					stream: item.stream,
					timestamp: tsMatch[1]!,
					line: tsMatch[2] ?? '',
				});
			} else {
				result.push({
					stream: item.stream,
					timestamp: new Date().toISOString(),
					line,
				});
			}
		}
	}
	return result;
}
