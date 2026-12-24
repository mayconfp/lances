import { defineConfig } from "vitest/config";

/**
 * Os testes NUNCA falam com a Veno de verdade (não existe sandbox: toda chamada
 * é dinheiro real). Estas variáveis têm prioridade sobre o .env, porque o dotenv
 * não sobrescreve o que já está definido em process.env.
 */
export default defineConfig({
  test: {
    env: {
      NODE_ENV: "test",
      PAYMENT_PROVIDER: "mock",
      DEV_PAYMENTS: "true",
      VENO_CLIENT_ID: "",
      VENO_CLIENT_SECRET: "",
      VENO_WEBHOOK_SECRET: "",
      VENO_WEBHOOK_URL: "",
      R2_ACCOUNT_ID: "",
      R2_ACCESS_KEY_ID: "",
      R2_SECRET_ACCESS_KEY: "",
      R2_PUBLIC_BUCKET: "",
      R2_PRIVATE_BUCKET: "",
      R2_PUBLIC_URL: "",
      R2_ENDPOINT: "",
    },
  },
});
