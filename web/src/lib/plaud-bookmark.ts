/**
 * Bookmark for Plaud 4.0 accounts, run by the user on web.plaud.ai. It asks
 * Plaud for a sign-in of its own and copies it; nothing is sent elsewhere.
 */
export const PLAUD_BOOKMARK = 'javascript:' + `(async()=>{try{
const id=Object.keys(JSON.parse(localStorage.getItem('pld_session.tokens')).byWsId)[0];
let host='https://api.plaud.ai';try{host=JSON.parse(localStorage.getItem('pld_plaud_user_api_domain')).domain||host}catch(e){}
const r=await(await fetch(host+'/user-app/auth/workspace/token/'+id,{method:'POST',credentials:'include'})).json();
if(r.status!==0)throw new Error(r.msg);
const s=JSON.stringify({workspaceId:r.data.workspace_id||id,token:r.data.workspace_token,refreshToken:r.data.refresh_token,host});
try{await navigator.clipboard.writeText(s);alert('Copied. Paste it into OpenPlod.')}catch(e){prompt('Copy this into OpenPlod:',s)}
}catch(e){alert('Sign in at web.plaud.ai first. ('+e.message+')')}})()`.replace(/\n/g, '')
