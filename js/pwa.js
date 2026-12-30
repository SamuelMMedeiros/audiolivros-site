(function(){
 var deferred=null,listeners=[];
 function standalone(){return matchMedia("(display-mode: standalone)").matches||navigator.standalone===true}
 function emit(){listeners.forEach(function(f){try{f()}catch(e){}})}
 function persist(){if(navigator.storage&&navigator.storage.persist)navigator.storage.persist().catch(function(){})}
 addEventListener("beforeinstallprompt",function(e){e.preventDefault();deferred=e;emit()});
 addEventListener("appinstalled",function(){deferred=null;persist();emit()});
 if("serviceWorker" in navigator)addEventListener("load",function(){navigator.serviceWorker.register("sw.js").catch(function(){})});
 if(standalone())persist();
 window.AudiolivrosPWA={installed:standalone,canInstall:function(){return !!deferred},
  onChange:function(f){listeners.push(f)},
  install:async function(){if(standalone())return "installed";if(!deferred)return "manual";
   deferred.prompt();var r=await deferred.userChoice;deferred=null;emit();
   if(r&&r.outcome==="accepted")persist();return r?r.outcome:"dismissed"}};
})();
