import { z } from 'zod';

export const CloudflareAccountSchema = z.object({
	id: z.string(),
	name: z.string(),
});
export type CloudflareAccount = z.infer<typeof CloudflareAccountSchema>;

export const CloudflareZoneSchema = z.object({
	id: z.string(),
	name: z.string(),
	status: z.string(),
});
export type CloudflareZone = z.infer<typeof CloudflareZoneSchema>;

export const CloudflareTunnelSummarySchema = z.object({
	id: z.string(),
	name: z.string(),
	status: z.string().optional(),
	createdAt: z.string().optional(),
});
export type CloudflareTunnelSummary = z.infer<typeof CloudflareTunnelSummarySchema>;

export const ServiceDomainModeSchema = z.enum(['tunnel', 'dns']);
export type ServiceDomainMode = z.infer<typeof ServiceDomainModeSchema>;

export const ServiceDomainSrvConfigSchema = z.object({
	service: z
		.string()
		.trim()
		.regex(/^_[a-z0-9-]+$/i, 'SRV service must start with _ (e.g. _minecraft)'),
	proto: z.enum(['_tcp', '_udp']).default('_tcp'),
	priority: z.number().int().min(0).max(65535).default(0),
	weight: z.number().int().min(0).max(65535).default(5),
});
export type ServiceDomainSrvConfig = z.infer<typeof ServiceDomainSrvConfigSchema>;

export const CloudflareTunnelStatusSchema = z.object({
	configured: z.boolean(),
	hasApiToken: z.boolean().default(false),
	accountId: z.string().optional(),
	accountName: z.string().optional(),
	defaultZoneId: z.string().optional(),
	defaultZoneName: z.string().optional(),
	tunnelId: z.string().optional(),
	tunnelName: z.string().optional(),
	tunnelCnameTarget: z.string().optional(),
	containerStatus: z.enum(['running', 'stopped', 'missing', 'offline']),
	containerId: z.string().optional(),
	exposePanelHost: z.string().optional(),
	zones: z.array(CloudflareZoneSchema).default([]),
	activeDomainsCount: z.number().int().nonnegative().default(0),
	directDnsEnabled: z.boolean().default(false),
	hasPublicNic: z.boolean().default(false),
	detectedPublicIp: z.string().optional(),
	publicIpOverride: z.string().optional(),
	effectivePublicIp: z.string().optional(),
	lastSyncedAt: z.string().optional(),
	lastError: z.string().optional(),
});
export type CloudflareTunnelStatus = z.infer<typeof CloudflareTunnelStatusSchema>;

export const ServiceDomainSchema = z.object({
	id: z.string(),
	serviceId: z.string(),
	projectId: z.string(),
	mode: ServiceDomainModeSchema.default('tunnel'),
	hostname: z.string().min(1).max(255),
	zoneId: z.string().min(1),
	zoneName: z.string().min(1),
	containerPort: z.number().int().min(1).max(65535),
	hostPort: z.number().int().min(1).max(65535).optional(),
	targetIp: z.string().optional(),
	protocol: z.enum(['http', 'https', 'tcp', 'udp']).default('http'),
	pathPrefix: z.string().max(255).optional(),
	noTlsVerify: z.boolean().default(false),
	srv: ServiceDomainSrvConfigSchema.optional(),
	srvRecordId: z.string().optional(),
	enabled: z.boolean().default(true),
	dnsRecordId: z.string().optional(),
	status: z.enum(['active', 'pending', 'error']).default('pending'),
	lastError: z.string().optional(),
	createdAt: z.string(),
	updatedAt: z.string(),
});
export type ServiceDomain = z.infer<typeof ServiceDomainSchema>;

export const ConnectCloudflareInputSchema = z.object({
	apiToken: z.string().trim().min(10, 'Cloudflare API Token is required'),
});
export type ConnectCloudflareInput = z.infer<typeof ConnectCloudflareInputSchema>;

export const SetupCloudflareTunnelInputSchema = z.object({
	accountId: z.string().trim().min(1, 'Cloudflare Account is required'),
	accountName: z.string().trim().optional(),
	defaultZoneId: z.string().trim().optional(),
	defaultZoneName: z.string().trim().optional(),
	tunnelId: z.string().trim().optional(),
	tunnelName: z.string().trim().min(1).max(100).optional(),
	exposePanelHost: z.string().trim().max(255).nullable().optional(),
});
export type SetupCloudflareTunnelInput = z.infer<typeof SetupCloudflareTunnelInputSchema>;

export const UpdateCloudflareDirectDnsInputSchema = z.object({
	enabled: z.boolean(),
	publicIpOverride: z
		.string()
		.trim()
		.regex(/^(?:\d{1,3}\.){3}\d{1,3}$/, 'Enter a valid IPv4 address (e.g. 172.239.6.77)')
		.nullable()
		.optional(),
});
export type UpdateCloudflareDirectDnsInput = z.infer<typeof UpdateCloudflareDirectDnsInputSchema>;

export const CreateServiceDomainInputSchema = z
	.object({
		mode: ServiceDomainModeSchema.default('tunnel'),
		hostname: z
			.string()
			.trim()
			.toLowerCase()
			.min(1, 'Hostname is required')
			.max(255)
			.regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/, 'Enter a valid hostname (e.g. app.example.com)'),
		zoneId: z.string().trim().min(1, 'Cloudflare Zone is required'),
		containerPort: z.number().int().min(1).max(65535).optional(),
		hostPort: z.number().int().min(1).max(65535).optional(),
		protocol: z.enum(['http', 'https', 'tcp', 'udp']).default('http'),
		pathPrefix: z.string().trim().max(255).optional(),
		noTlsVerify: z.boolean().default(false),
		srv: ServiceDomainSrvConfigSchema.optional(),
	})
	.superRefine((val, ctx) => {
		if (val.mode === 'tunnel' && !val.containerPort) {
			ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Container port is required for Cloudflare Tunnel routes', path: ['containerPort'] });
		}
		if (val.mode === 'dns' && !val.hostPort) {
			ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Host port is required for Direct DNS (A-record) routes', path: ['hostPort'] });
		}
	});
export type CreateServiceDomainInput = z.infer<typeof CreateServiceDomainInputSchema>;

export const UpdateServiceDomainInputSchema = z.object({
	containerPort: z.number().int().min(1).max(65535).optional(),
	hostPort: z.number().int().min(1).max(65535).optional(),
	protocol: z.enum(['http', 'https', 'tcp', 'udp']).optional(),
	pathPrefix: z.string().trim().max(255).nullable().optional(),
	noTlsVerify: z.boolean().optional(),
	srv: ServiceDomainSrvConfigSchema.nullable().optional(),
	enabled: z.boolean().optional(),
});
export type UpdateServiceDomainInput = z.infer<typeof UpdateServiceDomainInputSchema>;
