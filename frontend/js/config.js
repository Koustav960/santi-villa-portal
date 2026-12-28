// Stores shared frontend runtime configuration for the Santi Villa Billing System.
// Resolves API_BASE_URL dynamically for both local development and cloud deployments.
const isStaticDevServer =
  window.location.port === "5500" || window.location.protocol === "file:";

export const API_BASE_URL = isStaticDevServer
  ? "http://127.0.0.1:5000/api"
  : `${window.location.origin}/api`;
