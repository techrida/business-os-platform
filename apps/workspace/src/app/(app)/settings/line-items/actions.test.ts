import {expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
vi.mock('next/cache',()=>({revalidatePath:vi.fn()}));
vi.mock('../guard',()=>({requireSection:vi.fn(async()=>({}))}));
const {call}=vi.hoisted(()=>({call:vi.fn()}));
vi.mock('@/lib/api-procurement',()=>({call,seg:encodeURIComponent}));
import {saveReference} from './actions';
it('sends the displayed version on catalog writes and addresses suggestions independently',async()=>{
 for(const [table,op,method,path,body] of [
  ['units','edit','PATCH','units/abc',{code:'pcs',expectedVersion:3}],
  ['units','delete','DELETE','units/abc',{expectedVersion:3}],
  ['suggestions','promote','POST','sales-line-suggestions/abc/add',{}],
  ['suggestions','clear','DELETE','sales-line-suggestions/abc',{}],
 ] as const){
 const data=new FormData();
 for(const [k,v] of Object.entries({table,op,id:'abc',version:'3',code:'pcs'}))data.set(k,v);
 await saveReference(data);
 expect(call).toHaveBeenLastCalledWith({},'/v1/admin/'+path,expect.anything(),expect.objectContaining({method,body:JSON.stringify(body)}));
 }
});
