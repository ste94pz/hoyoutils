$ErrorActionPreference = 'Stop'

Add-Type @'
using System;
using System.Runtime.InteropServices;

public static class ConfigurationFileNative {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    public static extern bool ReplaceFileW(string target, string replacement, string backup,
        uint flags, IntPtr exclude, IntPtr reserved);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    public static extern bool MoveFileExW(string source, string target, uint flags);
}
'@

function Move-ConfigurationFile([string] $Source, [string] $Target) {
    # Publish on the same volume, with write-through and without replacing a destination.
    if (-not [ConfigurationFileNative]::MoveFileExW($Source, $Target, 8)) {
        throw 'MoveFileExW failed.'
    }
}

function Assert-RegularConfigurationFile([string] $Path) {
    $attributes = [IO.File]::GetAttributes($Path)
    if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
        throw 'Expected a regular file without reparse points.'
    }
}

function Restore-ConfigurationBackup([string] $Path, [string] $Backup) {
    if ([IO.File]::Exists($Backup)) {
        Assert-RegularConfigurationFile $Backup
        if ([IO.File]::Exists($Path)) {
            Assert-RegularConfigurationFile $Path
            [IO.File]::Delete($Backup)
        } else {
            Move-ConfigurationFile $Backup $Path
        }
    }
}

try {
    $reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.UTF8Encoding]::new($false, $true))
    try {
        $operation = $reader.ReadToEnd() | ConvertFrom-Json
    } finally {
        $reader.Dispose()
    }
    $target = [string] $operation.path
    $backup = [string] $operation.backup
    if ($operation.recover) {
        Restore-ConfigurationBackup $target $backup
        exit 0
    }

    $temporary = [IO.Path]::Combine([IO.Path]::GetDirectoryName($target),
        ('.hoyoutils-secrets-' + [Guid]::NewGuid().ToString() + '.tmp'))
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $security = [Security.AccessControl.FileSecurity]::new()
    $security.SetAccessRuleProtection($true, $false)
    $security.SetOwner($sid)
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))

    $created = $false
    try {
        $stream = [IO.FileStream]::new($temporary, 'CreateNew', 'FullControl', 'None', 4096, 'WriteThrough', $security)
        $created = $true
        try {
            $access = $stream.GetAccessControl()
            $rules = $access.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
            if (-not $access.AreAccessRulesProtected -or $rules.Count -ne 1 -or
                $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow') {
                throw 'The temporary file does not have the expected private access rules.'
            }
            $bytes = [Text.UTF8Encoding]::new($false, $true).GetBytes([string] $operation.text)
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Flush($true)
        } finally {
            $stream.Dispose()
        }

        if ($operation.create) {
            Move-ConfigurationFile $temporary $target
        } else {
            Assert-RegularConfigurationFile $target
            # Keep a backup so the documented partial failures can restore the original file and DACL.
            if ([IO.File]::Exists($backup) -or [IO.Directory]::Exists($backup)) {
                throw 'A previous replacement still needs recovery.'
            }
            if (-not [ConfigurationFileNative]::ReplaceFileW($target, $temporary, $backup, 0, [IntPtr]::Zero, [IntPtr]::Zero)) {
                if ((-not [IO.File]::Exists($target)) -and [IO.File]::Exists($backup)) {
                    Move-ConfigurationFile $backup $target
                }
                throw 'ReplaceFileW failed.'
            }
            [IO.File]::Delete($backup)
        }
    } finally {
        if ($created -and [IO.File]::Exists($temporary)) {
            [IO.File]::Delete($temporary)
        }
    }
    exit 0
} catch {
    # PowerShell exceptions can include portions of the input. The caller needs only the status.
    exit 1
}
