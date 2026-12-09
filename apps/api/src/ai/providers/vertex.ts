import { ServiceUnavailableException } from '@nestjs/common';
import { GoogleAuth } from 'google-auth-library';
import { OpenAiCompatibleProvider } from './openai-compatible';

export interface VertexConfig {
  projectId?: string;
  location: string;
  /** Path to a service-account JSON file, kept outside the repository. */
  credentialsFile?: string;
}

/** `global` uses the host without a region prefix. */
export function vertexBaseUrl(projectId: string, location: string): string {
  const host = location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${encodeURIComponent(projectId)}/locations/${location}/endpoints/openapi`;
}

/**
 * Gemini on Vertex AI through its OpenAI-compatible endpoint. Model ids carry the publisher, e.g. "google/gemini-2.5-flash".
 * Access tokens are minted from the service-account file (cached and refreshed by the library). No ambient Google credentials.
 */
export function vertexProvider(cfg: VertexConfig, getToken?: () => Promise<string>): OpenAiCompatibleProvider {
  const ready = !!cfg.projectId && !!cfg.credentialsFile;
  const auth = ready && !getToken ? new GoogleAuth({ keyFilename: cfg.credentialsFile, scopes: ['https://www.googleapis.com/auth/cloud-platform'] }) : undefined;
  return new OpenAiCompatibleProvider({
    id: 'vertex',
    baseUrl: ready ? vertexBaseUrl(cfg.projectId!, cfg.location) : undefined,
    keyName: 'VERTEX_PROJECT_ID and VERTEX_CREDENTIALS_FILE',
    getToken:
      getToken ??
      (ready
        ? async () => {
            try {
              const token = await auth!.getAccessToken();
              if (!token) throw new Error('empty token');
              return token;
            } catch {
              // The library's message can name the file or echo parts of the credentials: say nothing of it.
              throw new ServiceUnavailableException("Google Vertex AI rejected the server's credentials");
            }
          }
        : undefined),
  });
}
