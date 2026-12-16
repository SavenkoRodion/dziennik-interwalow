const DEVICE_KEY='dziennik-interwalow-device-v1';
function detectRole(){
 const uaMobile=navigator.userAgentData?.mobile;
 if(typeof uaMobile==='boolean')return uaMobile?'phone':'desktop';
 return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)?'phone':'desktop';
}
export function loadDevice(writable=true){
 let saved=null;
 try{saved=JSON.parse(localStorage.getItem(DEVICE_KEY));}catch(error){}
 const base=saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{};
 const deviceId=typeof base.deviceId==='string'&&base.deviceId?base.deviceId:crypto.randomUUID();
 const role=['desktop','phone'].includes(base.role)?base.role:detectRole();
 const device={...base,deviceId,role};
 if(writable && (saved===null||saved.deviceId!==deviceId||saved.role!==role))
  localStorage.setItem(DEVICE_KEY,JSON.stringify(device));
 return device;
}
