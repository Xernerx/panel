import { z } from 'zod';

export const PulseLinkConfigSchema = z.object({
	apiBaseUrl: z.string().url().default('https://pulse.xernerx.com'),
	relayWsUrl: z.string().min(1).default('wss://relay.pulse.xernerx.com'),
	userId: z.string().optional(),
	username: z.string().optional(),
	serverId: z.string().optional(),
	siteId: z.string().optional(),
	siteName: z.string().optional(),
	serverName: z.string().min(1).max(100),
	panelPort: z.number().int().min(1).max(65535).default(4060),
	panelPublicUrl: z.string().max(255).optional(),
	hasServerToken: z.boolean().default(false),
});
export type PulseLinkConfig = z.infer<typeof PulseLinkConfigSchema>;

export const PulseLinkStatusSchema = z.object({
	linked: z.boolean(),
	connected: z.boolean(),
	relayWsUrl: z.string(),
	apiBaseUrl: z.string(),
	lastHeartbeatAt: z.string().optional(),
	lastError: z.string().optional(),
	config: PulseLinkConfigSchema,
});
export type PulseLinkStatus = z.infer<typeof PulseLinkStatusSchema>;

export const PulseHeadlessStatusSchema = z.object({
	enabled: z.boolean(),
	mode: z.enum(['managed', 'external', 'disabled']),
	state: z.enum(['running', 'installing', 'starting', 'stopped', 'error']),
	port: z.number().int().default(4050),
	url: z.string(),
	installDir: z.string().optional(),
	enrolled: z.boolean().default(false),
	connectedToRelay: z.boolean().default(false),
	deviceName: z.string().optional(),
	siteName: z.string().optional(),
	lastError: z.string().optional(),
	logs: z.array(z.string()).default([]),
});
export type PulseHeadlessStatus = z.infer<typeof PulseHeadlessStatusSchema>;
