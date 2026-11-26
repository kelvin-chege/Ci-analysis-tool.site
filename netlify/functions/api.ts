import serverless from 'serverless-http';
import { app } from '../../server';

const baseHandler = serverless(app);

export const handler = async (event: any, context: any) => {
  // Normalize Netlify redirect path so Express receives /api/* routes cleanly
  if (event?.path && event.path.startsWith('/.netlify/functions/api')) {
    const rest = event.path.slice('/.netlify/functions/api'.length);
    event.path = `/api${rest.startsWith('/') ? rest : `/${rest}`}`;
  }
  return baseHandler(event, context);
};
