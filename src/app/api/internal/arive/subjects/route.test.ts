import { expect,it,vi } from 'vitest';
import { GET } from './route';
const run=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/subjectRecovery',()=>({runSubjectRecovery:run}));
it('requires a production scheduler credential',async()=>{
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('CRON_SECRET','example');
  try {
    for(const authorization of ['', 'Bearer invalid','Bearer example']){
      const response=await GET(new Request('https://example.test/',{headers:{authorization}}));
      expect(response.status).toBe(authorization==='Bearer example'?204:401);
    }
    expect(run).toHaveBeenCalledOnce();
  } finally { vi.unstubAllEnvs(); }
});
