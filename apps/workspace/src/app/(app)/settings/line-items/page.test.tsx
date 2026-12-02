import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
vi.mock('next/navigation',()=>({useRouter:()=>({refresh:vi.fn()})}));
vi.mock('next/cache',()=>({revalidatePath:vi.fn()}));
const {guard,load}=vi.hoisted(()=>({guard:vi.fn(),load:vi.fn(async()=>({titles:[],hs:[],units:[],defaults:[],suggestions:[]}))}));
vi.mock('../guard',()=>({requireSection:guard}));
vi.mock('@/lib/api-master-data',()=>({loadCatalog:load}));
vi.mock('@/lib/api-admin',()=>({getSetting:async()=>({value:{mode:'optional'},version:null})}));
import Page from './page';
it('renders four catalogs and suggestions for an editor',async()=>{
 const html=renderToStaticMarkup(await Page());
 for(const name of ['Titles','HS codes','Units','Line-item defaults','Suggestions','No suggestions yet'])expect(html).toContain(name);
});
it('checks section access before loading tenant data',async()=>{
 load.mockClear();guard.mockRejectedValueOnce(new Error('redirect to denied'));
 await expect(Page()).rejects.toThrow('redirect to denied');
 expect(guard).toHaveBeenCalledWith('line-items');
 expect(load).not.toHaveBeenCalled();
});
