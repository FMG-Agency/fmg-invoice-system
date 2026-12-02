import {runTaskReminders} from '../../../lib/task-reminders';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
export async function GET(request:Request){
 if(!process.env.TASK_REMINDER_SECRET || request.headers.get('authorization')!==`Bearer ${process.env.TASK_REMINDER_SECRET}`)return Response.json({error:'Unauthorized'},{status:401});
 return Response.json(await runTaskReminders(),{headers:{'cache-control':'no-store'}});
}
