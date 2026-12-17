// Fetch a file from David's OneDrive for Business through Microsoft Graph (app only).
// Railway variables:
//   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET  Azure app with Files.Read.All (application, admin consented)
//   ONEDRIVE_USER        OneDrive owner, e.g. David@SereneSecurity.onmicrosoft.com
//   ONEDRIVE_ORDERS_PATH defaults to "Serene Security/Orders" (relative to the OneDrive root)
let token = null;

export function oneDriveConfigured() {
  return Boolean(process.env.MS_TENANT_ID && process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET && process.env.ONEDRIVE_USER);
}

async function getToken() {
  if (token && token.expires > Date.now() + 60_000) return token.value;
  const res = await fetch(`https://login.microsoftonline.com/${process.env.MS_TENANT_ID}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.MS_CLIENT_ID,
      client_secret: process.env.MS_CLIENT_SECRET,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    }),
  });
  if (!res.ok) throw new Error(`Microsoft sign in failed (${res.status})`);
  const j = await res.json();
  token = { value: j.access_token, expires: Date.now() + j.expires_in * 1000 };
  return token.value;
}

// Returns the file as a Buffer, or null when it isn't there
export async function fetchOrderForm(fileName) {
  const folder = (process.env.ONEDRIVE_ORDERS_PATH || 'Serene Security/Orders').replace(/^\/+|\/+$/g, '');
  const path = `${folder}/${fileName}`.split('/').map(encodeURIComponent).join('/');
  const user = encodeURIComponent(process.env.ONEDRIVE_USER);
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${user}/drive/root:/${path}:/content`, {
    headers: { Authorization: `Bearer ${await getToken()}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`OneDrive ${res.status} reading ${fileName}`);
  return Buffer.from(await res.arrayBuffer());
}
