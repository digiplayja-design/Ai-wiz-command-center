import {bundleWorkflowCode, DefaultLogger} from '@temporalio/worker';
import {writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const {code} = await bundleWorkflowCode({
  workflowsPath:fileURLToPath(new URL('./workflow.cjs',import.meta.url)),
  logger:new DefaultLogger('WARN')
});
await writeFile(new URL('./workflow.bundle.js',import.meta.url),code);
