/**
 * A job of Windows, for a test. An application that starts programs (a terminal that came from the
 * Store, an editor, an agent's shell) keeps them in a job, and when it is closed or updated Windows
 * ends everything in that job at once. Here a test makes such a job of its own, puts a program of
 * its own into it, asks who else is in it, and ends it.
 *
 * The job is held by a PowerShell that the test speaks to line by line; Node has no way to a job.
 * Nothing but what the test puts into the job, and what that starts, is ever ended by it.
 *
 * (Kept outside test/: the test runner takes every file of that folder for a test.)
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

/** What the PowerShell that holds the job does: one line asked, one line answered. (Plain ASCII: nothing else comes its way.) */
const HOLDER = `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Agentograd -Name TestJob -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern IntPtr CreateJobObject(IntPtr attributes, string name);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool TerminateJobObject(IntPtr job, uint code);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
[DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
'@
$job = [Agentograd.TestJob]::CreateJobObject([IntPtr]::Zero, $null)
if ($job -eq [IntPtr]::Zero) { throw 'Windows made no job' }
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $word, $number = $line.Trim().Split(' ')
  $said = 'unknown'
  if ($word -eq 'take') {
    # (the rights to put a process into a job: to set its quota, and to end it)
    $process = [Agentograd.TestJob]::OpenProcess(0x0101, $false, [uint32]$number)
    if ($process -ne [IntPtr]::Zero) {
      if ([Agentograd.TestJob]::AssignProcessToJobObject($job, $process)) { $said = 'taken' }
      [void][Agentograd.TestJob]::CloseHandle($process)
    }
  } elseif ($word -eq 'has') {
    # (the right to ask a little about a process)
    $process = [Agentograd.TestJob]::OpenProcess(0x1000, $false, [uint32]$number)
    if ($process -eq [IntPtr]::Zero) { $said = 'gone' } else {
      $inJob = $false
      if ([Agentograd.TestJob]::IsProcessInJob($process, $job, [ref]$inJob)) { $said = if ($inJob) { 'yes' } else { 'no' } }
      [void][Agentograd.TestJob]::CloseHandle($process)
    }
  } elseif ($word -eq 'end') {
    if ([Agentograd.TestJob]::TerminateJobObject($job, 1)) { $said = 'ended' }
  }
  [Console]::Out.WriteLine($said)
}
`;

/**
 * Makes a job.
 * @param env the environment of the PowerShell that holds it
 * @returns
 *   `take` puts a running process into the job (what it starts from then on is in the job too);
 *   `has` says whether a process is in the job, null when there is no such process any more;
 *   `end` ends everything in the job; `close` lets the job go (what is in it is not ended by that)
 */
async function makeJob(env: NodeJS.ProcessEnv): Promise<{take: (pid: number) => Promise<void>, has: (pid: number) => Promise<boolean|null>, end: () => Promise<void>, close: () => Promise<unknown>}> {
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(HOLDER, 'utf16le').toString('base64')], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let heard = '';
  let complaint = '';
  /** who waits for the next line */
  let waiting: {resolve: (line: string) => void, reject: (failure: Error) => void}|null = null;
  const closed = new Promise(resolve => holder.once('close', resolve));
  const deliver = () => {
    const end = heard.indexOf('\n');
    if (end === -1 || !waiting) return;
    const line = heard.slice(0, end).trim();
    heard = heard.slice(end + 1);
    const { resolve } = waiting;
    waiting = null;
    resolve(line);
  };
  holder.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    heard += chunk;
    deliver();
  });
  holder.stderr.setEncoding('utf8').on('data', (chunk: string) => { complaint += chunk; });
  holder.on('error', err => { complaint += err.message; });
  closed.then(() => {
    if (waiting) waiting.reject(new Error(`the PowerShell that holds the job is gone: ${complaint.trim() || 'it said nothing'}`));
  });
  const answer = () => new Promise<string>((resolve, reject) => {
    assert.equal(waiting, null, 'one question at a time');
    waiting = { resolve, reject };
    deliver();
  });
  const ask = (line: string) => {
    holder.stdin.write(`${line}\n`);
    return answer();
  };
  // (it compiles its few lines of C# first: that takes a moment)
  assert.equal(await answer(), 'ready');
  return {
    async take(pid) {
      assert.equal(await ask(`take ${pid}`), 'taken', `process ${pid} could not be put into the job`);
    },
    async has(pid) {
      const said = await ask(`has ${pid}`);
      assert.ok(['yes', 'no', 'gone'].includes(said), `whether process ${pid} is in the job could not be learnt: ${said}`);
      return said === 'gone' ? null : said === 'yes';
    },
    async end() {
      assert.equal(await ask('end'), 'ended');
    },
    close() {
      holder.stdin.end();
      return closed;
    },
  };
}

export { makeJob };
