import { apiRequest } from '../../../ui/src/plugin-host';

const headers = { 'Content-Type': 'application/json' };

// Mail mutations deliberately opt out of native transport retries: an interrupted
// response does not establish whether SMTP delivery or an IMAP mutation happened.
export async function mailRequest<T>(
  projectId: string,
  operation: string,
  params: Record<string, string | number> = {},
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await mailResponse(
    projectId,
    operation,
    params,
    body,
    signal,
  );
  return response.json();
}
export async function mailResponse(
  projectId: string,
  operation: string,
  params: Record<string, string | number> = {},
  body?: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const query = new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)]),
  ).toString();
  // An empty trailing '?' is signed literally on desktop, but removed by
  // server URL normalization, so omit it when there are no parameters.
  return apiRequest(
    `/api/projects/${encodeURIComponent(projectId)}/mail/${operation}${query ? `?${query}` : ''}`,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      signal,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    {
      allowRemoteRetry: false,
      binaryResponse: operation === 'attachment',
      errorMessage: 'Mail request failed',
    },
  );
}
