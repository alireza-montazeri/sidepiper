/**
 * What runs each command on Windows: the PowerShell that comes with Windows, which puts the command in a Windows job.
 * A job ends every program in it together, also those that separated themselves, and also when SidePiper or VS Code
 * crashes, because the job ends when the last handle to it closes (D-81).
 *
 * The command and its folder come in variables of the environment, never in the text of this script, so that no quote
 * in a command can change what the script does. They are removed before the command starts.
 *
 * SidePiper and this script talk over the script's own input and error output, which the command doesn't get. The
 * command's output and errors both go to the script's output, as a terminal shows them.
 */
export const JOB_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class SidePiperJob
{
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimit { public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass; }
    [StructLayout(LayoutKind.Sequential)]
    struct IoCounters { public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes; }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimit { public BasicLimit Basic; public IoCounters Io; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }
    [StructLayout(LayoutKind.Sequential)]
    struct Accounting { public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime; public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo { public int cb; public string lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags; public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInformation { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    struct SecurityAttributes { public int nLength; public IntPtr lpSecurityDescriptor; public int bInheritHandle; }

    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimit info, int length);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int infoClass, out Accounting info, int length, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int infoClass, IntPtr info, int length, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessW(string application, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInformation information);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateFileW(string name, uint access, uint share, ref SecurityAttributes attributes, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll")] static extern bool SetConsoleOutputCP(uint codePage);
    [DllImport("kernel32.dll")] static extern bool SetConsoleCP(uint codePage);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    const uint KillOnJobClose = 0x2000;
    const uint CreateSuspended = 0x4;
    const uint CreateUnicodeEnvironment = 0x400;
    const int UseStdHandles = 0x100;
    const uint HandleInherit = 1;

    static IntPtr job;
    static Stream control;
    static readonly object writing = new object();

    static void Tell(string line)
    {
        lock (writing)
        {
            byte[] bytes = Encoding.ASCII.GetBytes("sidepiper:" + line + "\n");
            control.Write(bytes, 0, bytes.Length);
            control.Flush();
        }
    }

    static uint Active()
    {
        Accounting accounting;
        return QueryInformationJobObject(job, 1, out accounting, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero) ? accounting.ActiveProcesses : 0;
    }

    /** Ends every program in the job, and waits until they are gone. */
    static void EndAll()
    {
        TerminateJobObject(job, 1);
        for (int waited = 0; Active() > 0 && waited < 5000; waited += 10) Thread.Sleep(10);
    }

    static string Pids()
    {
        int size = 8 + 4096 * IntPtr.Size;
        IntPtr list = Marshal.AllocHGlobal(size);
        try
        {
            if (!QueryInformationJobObject(job, 3, list, size, IntPtr.Zero)) return "";
            int count = Marshal.ReadInt32(list, 4);
            StringBuilder pids = new StringBuilder();
            for (int index = 0; index < count; index++) pids.Append(" ").Append(Marshal.ReadIntPtr(list, 8 + index * IntPtr.Size).ToInt64());
            return pids.ToString();
        }
        finally { Marshal.FreeHGlobal(list); }
    }

    /** "stop" ends everything. So does the end of the input, which means that SidePiper has gone. */
    static void Listen()
    {
        StreamReader input = new StreamReader(Console.OpenStandardInput(), Encoding.ASCII);
        string line;
        while ((line = input.ReadLine()) != null)
        {
            if (line == "pids") Tell("pids" + Pids());
            else if (line == "stop") EndAll();
        }
        EndAll();
        Thread.Sleep(2000);
        Environment.Exit(1);
    }

    public static void Run(string command, string folder)
    {
        control = Console.OpenStandardError();
        job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        ExtendedLimit limit = new ExtendedLimit();
        limit.Basic.LimitFlags = KillOnJobClose;
        if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref limit, Marshal.SizeOf(typeof(ExtendedLimit)))) { Tell("failed job"); return; }

        IntPtr input = GetStdHandle(-10), output = GetStdHandle(-11), error = GetStdHandle(-12);
        SetHandleInformation(input, HandleInherit, 0);
        SetHandleInformation(error, HandleInherit, 0);
        SetHandleInformation(output, HandleInherit, HandleInherit);
        SecurityAttributes inherited = new SecurityAttributes();
        inherited.nLength = Marshal.SizeOf(typeof(SecurityAttributes));
        inherited.bInheritHandle = 1;
        // Nobody can answer a question, so a command that asks one reads nothing and goes on or ends.
        IntPtr nothing = CreateFileW("NUL", 0x80000000, 3, ref inherited, 3, 0, IntPtr.Zero);
        // Windows' own commands then write UTF-8, as Node.js and most other programs do.
        SetConsoleOutputCP(65001);
        SetConsoleCP(65001);

        StartupInfo startup = new StartupInfo();
        startup.cb = Marshal.SizeOf(typeof(StartupInfo));
        startup.dwFlags = UseStdHandles;
        startup.hStdInput = nothing;
        startup.hStdOutput = output;
        startup.hStdError = output;
        ProcessInformation process;
        string shell = Path.Combine(Environment.SystemDirectory, "cmd.exe");
        // Started without running, so that nothing it starts can leave before it is in the job.
        StringBuilder line = new StringBuilder("\"" + shell + "\" /d /s /c \"" + command + "\"");
        if (!CreateProcessW(shell, line, IntPtr.Zero, IntPtr.Zero, true, CreateSuspended | CreateUnicodeEnvironment, IntPtr.Zero, folder, ref startup, out process)) { Tell("failed start " + Marshal.GetLastWin32Error()); return; }
        if (!AssignProcessToJobObject(job, process.hProcess)) { TerminateProcess(process.hProcess, 1); Tell("failed assign"); return; }
        Tell("started " + process.dwProcessId);
        Thread listener = new Thread(Listen);
        listener.IsBackground = true;
        listener.Start();
        ResumeThread(process.hThread);
        CloseHandle(process.hThread);
        WaitForSingleObject(process.hProcess, 0xFFFFFFFF);
        uint code;
        GetExitCodeProcess(process.hProcess, out code);
        // The command's own program has ended. Whatever it left running ends with it.
        bool left = Active() > 0;
        EndAll();
        Tell("ended " + code + (left ? " left" : ""));
    }
}
'@
$command = $env:SIDEPIPER_COMMAND
$folder = $env:SIDEPIPER_FOLDER
$modules = $env:SIDEPIPER_MODULES
Remove-Item Env:SIDEPIPER_COMMAND, Env:SIDEPIPER_FOLDER, Env:SIDEPIPER_MODULES -ErrorAction SilentlyContinue
# PowerShell adds folders of its own here, which would mislead a newer PowerShell that the command starts.
if ($modules) { $env:PSModulePath = $modules } else { Remove-Item Env:PSModulePath -ErrorAction SilentlyContinue }
[SidePiperJob]::Run($command, $folder)
`;
