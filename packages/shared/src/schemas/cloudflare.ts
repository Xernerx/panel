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
	lastSyncedAt: z.string().optional(),
	lastError: z.string().optional(),
});
export type CloudflareTunnelStatus = z.infer<typeof CloudflareTunnelStatusSchema>;

export const ServiceDomainSchema = z.object({
	id: z.string(),
	serviceId: z.string(),
	projectId: z.string(),
	hostname: z.string().min(1).max(255),
	zoneId: z.string().min(1),
	zoneName: z.string().min(1),
	containerPort: z.number().int().min(1).max(65535),
	protocol: z.enum(['http', 'https', 'tcp']).default('http'),
	pathPrefix: z.string().max(255).optional(),
	noTlsVerify: z.boolean().default(false),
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

export const CreateServiceDomainInputSchema = z.object({
	hostname: z
		.string()
		.trim()
		.toLowerCase()
		.min(1, 'Hostname is required')
		.max(255)
		.regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/, 'Enter a valid hostname (e.g. app.example.com)'),
	zoneId: z.string().trim().min(1, 'Cloudflare Zone is required'),
	containerPort: z.number().int().min(1).max(65535),
	protocol: z.enum(['http', 'https', 'tcp']).default('http'),
	pathPrefix: z.string().trim().max(255).optional(),
	noTlsVerify: z.boolean().default(false),
});
export type CreateServiceDomainInput = z.infer<typeof CreateServiceDomainInputSchema>;

export const UpdateServiceDomainInputSchema = z.object({
	containerPort: z.number().int().min(1).max(65535).optional(),
	protocol: z.enum(['http', 'https', 'tcp']).optional(),
	pathPrefix: z.string().trim().max(255).nullable().optional(),
	noTlsVerify: z.boolean().optional(),
	enabled: z.boolean().optional(),
});
export type UpdateServiceDomainInput = z.infer<typeof UpdateServiceDomainInputSchema>;
