// Trusted server interface. Arguments are obtained only from the verified owner
// gate. VM commands, URLs, filenames and caller-supplied flags are never accepted.
import {preflightV2,resumeV2} from './v2.mjs';
import {fileName,useEditor} from './desktop.mjs';
import {verifyBrowser,runBrowser,matchesSample} from './browser.mjs';
import {isDeepStrictEqual as equal} from 'node:util';
export {verifyResearch} from './research.mjs';

// Keep the authorization and observation separate so a malformed receipt
// cannot wake a computer, even if it conforms to the permitted field types.
function checkObservation(computer,observation){
  if(!matchesSample(computer.sample)||!equal(observation,computer.sample))
    throw Error('Unapproved browser evidence');
}

export async function verifyTools({browser,computer}){
  const {apiKey,id,name}=computer;
  checkObservation(computer,browser.sample);
  await verifyBrowser(browser);
  return preflightV2({apiKey,sandboxId:id,name});
}

export async function acquireBrowser({browser,reserve}){
  const {apiKey,project,sample}=browser;
  return runBrowser({apiKey,project,sample,reserve});
}

export async function acquireComputer({computer,observation,jobId,reserve,phase18=false}){
  const {apiKey,id,name}=computer;
  fileName(jobId);
  const sample=Object.freeze(structuredClone(observation));
  checkObservation(computer,sample);
  return resumeV2({apiKey,sandboxId:id,name,reserve,work:tools=>useEditor(tools,sample,jobId,phase18)});
}
