import { expect, it, vi } from 'vitest';
import { runSubjectRecovery, submittedStreet, subjectWriter } from './subjectRecovery';
vi.mock('server-only',()=>({}));
const mock=vi.hoisted(()=>({
  read:vi.fn(),write:vi.fn(),raw:vi.fn(),finish:vi.fn(),transaction:vi.fn(),lookup:vi.fn(),
}));
vi.mock('./prisma',()=>({prisma:{
  loan:{findUnique:mock.read,updateMany:mock.write},$queryRaw:mock.raw,$executeRaw:mock.finish,$transaction:mock.transaction,
}}));
vi.mock('./ariveRollout',()=>({isArivePracticeFile:async()=>false}));
vi.mock('./ariveTransportPrisma',()=>({getAriveTransportMetrics:async()=>({ready:true,remaining:30})}));
vi.mock('./currentLoanSubject',()=>({lookupCurrentLoanSubject:mock.lookup}));
it('retains complete subjects including units and ZIP+4',()=>{
  const full='100 Example Road, Unit 8B, Example, CA 90000-0001';
  expect(submittedStreet(full,'ca')).toBe(full);
  expect(submittedStreet(full,'NV')).toBeNull();
});
it.each(['TBD, Example, CA 90000','Unit 2, CA 90000','100 Road, Example, CA','100 Road, Example, CA 000','100 Road, Unknown, CA 99999',null])('rejects incomplete subjects %s',input=>{
  expect(submittedStreet(input)).toBeNull();
});

const address='100 Example Road, Example, CA 90000';
const sample={id:'a',loanNumber:'99999001',borrowerFirstName:'Alex',borrowerLastName:'Example',
  borrowerName:'Alex Example',propertyAddress:null,stage:'INTAKE',updatedAt:new Date(),
  loanOfficer:{email:'a@example.invalid'},processingPipeline:null,payrollCompRequests:[],pendingStpDispositions:[],
  tasks:[{title:'Submit +1',submissionData:{arriveLoanNumber:'99999001'}}]};
async function scenario(first:object,second:object,held=true){
  vi.resetAllMocks();
  mock.raw.mockResolvedValueOnce([{loan_id:'a',source_task:'s',lease:'l',attempts:0}]).mockResolvedValue([]);
  mock.transaction.mockImplementation(fn=>fn({loan:{findUnique:mock.read,updateMany:mock.write},
    $queryRaw:async()=>held?[{}]:[],$executeRaw:mock.finish}));
  mock.write.mockResolvedValue({count:1});
  mock.read.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  mock.lookup.mockResolvedValue(address);
  await runSubjectRecovery();
}
it('persists only the address on an unchanged verified loan',async()=>{
  await scenario(sample,sample);
  expect(mock.write).toHaveBeenCalledWith({where:{id:'a',updatedAt:sample.updatedAt,propertyAddress:null},data:{propertyAddress:address}});
});
it('uses a complete matching MISMO submission without provider traffic',async()=>{
  const row={...sample,tasks:[{title:'Submit +1',submissionData:{arriveLoanNumber:'99999001',subjectPropertyAddress:address}}]};
  await scenario(row,row);
  expect(mock.lookup).not.toHaveBeenCalled();
  expect(mock.write).toHaveBeenCalledOnce();
});
it('rejects stale or conflicting inputs',async()=>{
  for(const change of [{propertyAddress:'TBD'},{borrowerFirstName:'Other'},{stage:'CLOSED'},{loanNumber:'99999002'}]){
    await scenario(sample,{...sample,...change});
    expect(mock.write).not.toHaveBeenCalled();
  }
  await scenario(sample,sample,false);
  expect(mock.write).not.toHaveBeenCalled();
});

it('serializes commits and retries only transaction conflicts',async()=>{
  const write=subjectWriter();
  const order:number[]=[];
  const first=vi.fn().mockRejectedValueOnce({code:'P2034'}).mockRejectedValueOnce({meta:{code:'40001'}})
    .mockImplementation(async()=>{order.push(1);});
  await Promise.all([write(first),write(async()=>{order.push(2);})]);
  expect(first).toHaveBeenCalledTimes(3);
  expect(order).toEqual([1,2]);
  const unexpected=vi.fn().mockRejectedValue(new Error('unrelated'));
  await expect(write(unexpected)).rejects.toThrow('unrelated');
  expect(unexpected).toHaveBeenCalledOnce();
  await write(async()=>{order.push(3);});
  expect(order).toEqual([1,2,3]);
});
