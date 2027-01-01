(function(){
 var deferred=null,listeners=[];
 function standalone(){return matchMedia("(display-mode: standalone)").matches||navigator.standalone===true}
 function emit(){listeners.forEach(function(f){try{f()}catch(e){}})}
 var persistPedido=false;
 function persist(){if(persistPedido)return Promise.resolve(false);persistPedido=true;
  if(navigator.storage&&navigator.storage.persist)return navigator.storage.persist().catch(function(){return false});
  return Promise.resolve(false)}
 /* Voz/livro guardado merece persistência mesmo fora do app
    instalado: sem isso o navegador despeja OPFS/cache sob pressão. */
 function persistSeGrande(){if(navigator.storage&&navigator.storage.estimate)
  navigator.storage.estimate().then(function(e){if(e&&e.usage>50*1024*1024)persist()}).catch(function(){})}
 addEventListener("beforeinstallprompt",function(e){e.preventDefault();deferred=e;emit()});
 addEventListener("appinstalled",function(){deferred=null;persist();emit()});
 if("serviceWorker" in navigator)addEventListener("load",function(){navigator.serviceWorker.register("sw.js",{updateViaCache:"none"}).catch(function(){})});
 if(standalone())persist();
 addEventListener("load",persistSeGrande);
 window.AudiolivrosPWA={persistir:persist,installed:standalone,canInstall:function(){return !!deferred},
  onChange:function(f){listeners.push(f)},
  install:async function(){if(standalone())return "installed";if(!deferred)return "manual";
   deferred.prompt();var r=await deferred.userChoice;deferred=null;emit();
   if(r&&r.outcome==="accepted")persist();return r?r.outcome:"dismissed"}};
})();
