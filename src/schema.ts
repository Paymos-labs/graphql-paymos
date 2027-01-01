import { buildSchema, isObjectType, type GraphQLSchema } from "graphql";
import { PaymosConfigurationError } from "./errors.js";
import type { PaymosGraphQLContext } from "./loaders.js";
import { createPaymosResolvers, type CreatePaymosResolversOptions } from "./resolvers.js";
import { createPaymosTypeDefs } from "./sdl.js";

export type CreatePaymosExecutableSchemaOptions<TContext = PaymosGraphQLContext> =
  CreatePaymosResolversOptions<TContext>;

/**
 * Builds a standalone executable `GraphQLSchema` using pure `graphql` (`graphql@16`) with
 * zero `@graphql-tools/schema` runtime dependency.
 *
 * Requires an explicit `options.authorize` hook (fails closed with `PaymosConfigurationError`
 * if omitted).
 *
 * Works directly with `graphql()` from `graphql-js`, **GraphQL Yoga v5** (`createYoga({ schema })`),
 * **Apollo Server v4** (`new ApolloServer({ schema })`), **Envelop**, and **Mercurius**.
 */
export function createPaymosExecutableSchema<TContext = PaymosGraphQLContext>(
  options: CreatePaymosExecutableSchemaOptions<TContext>,
): GraphQLSchema {
  // Validate required authorize hook, credentials, opt-in boundaries, and sandbox test-key constraints first.
  const resolvers = createPaymosResolvers(options);
  const typeDefs = createPaymosTypeDefs({
    enableRefunds: options.enableRefunds === true,
    enablePayouts: options.enablePayouts === true,
    enableSandbox: options.enableSandbox === true,
  });

  const schema = buildSchema(typeDefs);

  for (const [typeName, fieldResolvers] of Object.entries(resolvers)) {
    const gqlType = schema.getType(typeName);
    if (!isObjectType(gqlType)) {
      throw new PaymosConfigurationError(
        `Paymos GraphQL type '${typeName}' is missing or not an object type.`,
      );
    }
    const fields = gqlType.getFields();
    for (const [fieldName, resolverFn] of Object.entries(fieldResolvers)) {
      const field = fields[fieldName];
      if (!field) {
        throw new PaymosConfigurationError(
          `Paymos resolver '${typeName}.${fieldName}' does not match any field in the generated SDL.`,
        );
      }
      field.resolve = resolverFn;
    }
  }

  return schema;
}
