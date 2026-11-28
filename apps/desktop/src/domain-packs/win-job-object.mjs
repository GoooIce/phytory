/**
 * Windows Job Object helper (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) for
 * zero-orphan cleanup of sidecar process trees on parent termination (ADR 0040).
 */
import { spawn } from 'node:child_process';

export const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

function buildPowerShellJobScript() {
  return [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class PhytoryJob {',
    '  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
    '  public static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);',
    '  [DllImport("kernel32.dll", SetLastError = true)]',
    '  public static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int length);',
    '  [DllImport("kernel32.dll", SetLastError = true)]',
    '  public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);',
    '  [DllImport("kernel32.dll", SetLastError = true)]',
    '  public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);',
    '  [DllImport("kernel32.dll", SetLastError = true)]',
    '  public static extern bool CloseHandle(IntPtr hObject);',
    '  [StructLayout(LayoutKind.Sequential)]',
    '  public struct JOBOBJECT_BASIC_LIMIT_INFORMATION {',
    '    public long PerProcessUserTimeLimit;',
    '    public long PerJobUserTimeLimit;',
    '    public uint LimitFlags;',
    '    public UIntPtr MinimumWorkingSetSize;',
    '    public UIntPtr MaximumWorkingSetSize;',
    '    public uint ActiveProcessLimit;',
    '    public UIntPtr Affinity;',
    '    public uint PriorityClass;',
    '    public uint SchedulingClass;',
    '  }',
    '  [StructLayout(LayoutKind.Sequential)]',
    '  public struct IO_COUNTERS {',
    '    public ulong ReadOperationCount; public ulong WriteOperationCount; public ulong OtherOperationCount;',
    '    public ulong ReadTransferCount; public ulong WriteTransferCount; public ulong OtherTransferCount;',
    '  }',
    '  [StructLayout(LayoutKind.Sequential)]',
    '  public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {',
    '    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;',
    '    public IO_COUNTERS IoInfo;',
    '    public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit;',
    '    public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;',
    '  }',
    '}',
    '"@',
    `$job = [PhytoryJob]::CreateJobObjectW([IntPtr]::Zero, $null)`,
    'if ($job -eq [IntPtr]::Zero) { throw "CreateJobObjectW failed" }',
    '$info = New-Object PhytoryJob+JOBOBJECT_EXTENDED_LIMIT_INFORMATION',
    `$info.BasicLimitInformation.LimitFlags = 0x2000`,
    '$size = [System.Runtime.InteropServices.Marshal]::SizeOf($info)',
    '$ok = [PhytoryJob]::SetInformationJobObject($job, 9, [ref]$info, $size)',
    'if (-not $ok) { throw "SetInformationJobObject failed" }',
    'while (($line = [Console]::In.ReadLine()) -ne $null) {',
    '  $pidVal = 0',
    '  if ([int]::TryParse($line.Trim(), [ref]$pidVal) -and $pidVal -gt 0) {',
    '    $proc = [PhytoryJob]::OpenProcess(0x001F0FFF, $false, $pidVal)',
    '    if ($proc -ne [IntPtr]::Zero) {',
    '      [void][PhytoryJob]::AssignProcessToJobObject($job, $proc)',
    '      [void][PhytoryJob]::CloseHandle($proc)',
    '    }',
    '  }',
    '}',
    '[void][PhytoryJob]::CloseHandle($job)',
  ].join('\n');
}

export function createWindowsJobObject({
  platform = process.platform,
  spawnHelperFn = spawn,
} = {}) {
  const supported = platform === 'win32';
  const assignedPids = new Set();
  let helper = null;

  function ensureHelper() {
    if (!supported || helper) return helper;
    const script = buildPowerShellJobScript();
    helper = spawnHelperFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        stdio: ['pipe', 'ignore', 'pipe'],
        windowsHide: true,
        shell: false,
      },
    );
    helper.once('exit', () => {
      helper = null;
    });
    return helper;
  }

  return {
    supported,
    limitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    async assignProcess(pid) {
      if (!supported || !Number.isInteger(pid) || pid <= 0) return false;
      const proc = ensureHelper();
      assignedPids.add(pid);
      if (proc?.stdin?.writable) {
        proc.stdin.write(`${pid}\n`);
      }
      return true;
    },
    isAssigned(pid) {
      return assignedPids.has(pid);
    },
    async close() {
      assignedPids.clear();
      if (!helper) return;
      const proc = helper;
      helper = null;
      try {
        proc.stdin?.end?.();
      } catch {}
      try {
        proc.kill?.();
      } catch {}
    },
  };
}
