import { z } from 'zod';
import { ENGINES, FILTER_OPS, LANGUAGES, ROLES, THEMES } from './model';

export * from './model';

export const usernameSchema = z.string().trim().min(3).max(64).regex(/^[\p{L}\p{N}._@-]+$/u);
export const passwordSchema = z.string().min(10).max(200);
export const loginSchema = z.object({ username: z.string().trim().min(1).max(200), password: z.string().min(1).max(200) });
export const setupSchema = z.object({
  token: z.string().min(1),
  store: z.discriminatedUnion('type', [
    z.object({ type: z.literal('sqlite') }),
    z.object({
      type: z.literal('mongodb'),
      uri: z.string().regex(/^mongodb(\+srv)?:\/\//),
      database: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/),
    }),
  ]),
  admin: z.object({ username: usernameSchema, password: passwordSchema }),
  language: z.enum(LANGUAGES),
});
export type SetupInput = z.infer<typeof setupSchema>;
export const preferencesSchema = z.object({ language: z.enum(LANGUAGES), theme: z.enum(THEMES) }).partial();
export const passwordChangeSchema = z.object({ current: z.string().max(200), next: passwordSchema });
export const userCreateSchema = z.object({ username: usernameSchema, password: passwordSchema, role: z.enum(ROLES) });
export const userUpdateSchema = z
  .object({ role: z.enum(ROLES), disabled: z.boolean(), password: passwordSchema })
  .partial();
export const connectionSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    engine: z.enum(ENGINES),
    host: z.string().trim().max(255).default(''),
    port: z.number().int().min(1).max(65535).optional(),
    username: z.string().max(128).default(''),
    /** Absent à la mise à jour : le mot de passe enregistré est conservé. */
    password: z.string().max(512).optional(),
    database: z.string().max(128).default(''),
    file: z.string().max(1024).default(''),
    tls: z.boolean().default(false),
    tlsVerify: z.boolean().default(true),
    /** MongoDB : enregistrement DNS SRV (mongodb+srv). */
    srv: z.boolean().default(false),
    userIds: z.array(z.string()).default([]),
  })
  .superRefine((c, ctx) => {
    const required = c.engine === 'sqlite' ? 'file' : 'host';
    if (!c[required]) ctx.addIssue({ code: 'custom', path: [required], message: 'required' });
  });
export type ConnectionInput = z.input<typeof connectionSchema>;
export type ConnectionData = Omit<z.output<typeof connectionSchema>, 'password'>;
export interface Connection extends ConnectionData {
  id: string;
  hasPassword: boolean;
}

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const values = z.record(z.string(), scalar);
const target = z.object({ db: z.string().min(1), schema: z.string().optional(), name: z.string().min(1) });
const filters = z
  .array(z.object({ column: z.string().min(1), op: z.enum(FILTER_OPS), value: z.string().max(10_000).optional() }))
  .max(20)
  .default([]);
const sort = z.array(z.object({ column: z.string().min(1), dir: z.enum(['asc', 'desc']) })).max(5).default([]);

export const browseSchema = target.extend({
  filters,
  sort,
  limit: z.number().int().min(1).max(500).default(50),
  offset: z.number().int().min(0).default(0),
});
export const countSchema = target.extend({ filters });
export const exportSchema = target.extend({ filters, sort, format: z.enum(['csv', 'json']) });
export const insertSchema = target.extend({ values: values.optional(), document: z.string().optional() });
export const updateSchema = insertSchema.extend({ key: values, original: z.string().optional() });
export const deleteSchema = target.extend({ key: values });
