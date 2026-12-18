// Loaded only in the Windows desktop sidecar. Resolve stable Node-API
// exports from the host (node.exe or renamed Electron) without a node.lib,
// delay-load hook, network download or per-Electron ABI rebuild.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <aclapi.h>
#include <stdbool.h>
#include <stdint.h>

typedef void *napi_env;
typedef void *napi_value;
typedef napi_value (*callback)(napi_env, void *);
typedef int (*create_fn)(napi_env, const char *, size_t, callback, void *, napi_value *);
typedef int (*create_str)(napi_env, const WCHAR *, size_t, napi_value *);
typedef int (*get_bool)(napi_env, bool, napi_value *);
typedef int (*set_property)(napi_env, napi_value, const char *, napi_value);
typedef int (*get_args)(napi_env, void *, size_t *, napi_value *, napi_value *, void **);
typedef int (*get_str)(napi_env, napi_value, WCHAR *, size_t, size_t *);
static get_bool getBoolean;
static create_str createString;
static get_args getArgs;
static get_str getString;
static const WCHAR machineKey[] = L"SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";

static size_t readValue(HKEY hive, const WCHAR *name, WCHAR *out) {
    DWORD bytes = 32768 * sizeof(WCHAR);
    // JS expands references against the inherited PATH, before supplementation.
    LSTATUS status = RegGetValueW(hive, hive == HKEY_CURRENT_USER ? L"Environment" : machineKey,
                                  name, RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND,
                                  NULL, out, &bytes);
    if (status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND) return 0;
    if (status != ERROR_SUCCESS) return SIZE_MAX;
    return wcsnlen(out, bytes / sizeof(WCHAR));
}

static napi_value registryPath(napi_env env, void *info) {
    WCHAR *paths = HeapAlloc(GetProcessHeap(), 0, 65537 * sizeof(WCHAR));
    if (!paths) return NULL;
    size_t n = readValue(HKEY_LOCAL_MACHINE, L"Path", paths);
    // Return undefined on either read error. Never publish a partial snapshot.
    napi_value result = NULL;
    if (n != SIZE_MAX) {
        if (n) paths[n++] = L';';
        size_t user = readValue(HKEY_CURRENT_USER, L"Path", paths + n);
        if (user != SIZE_MAX) createString(env, paths, n + user, &result);
    }
    HeapFree(GetProcessHeap(), 0, paths);
    return result;
}

// Query only names referenced in Path. User environment overrides machine.
static napi_value registryVariable(napi_env env, void *info) {
    napi_value arg, result = NULL;
    size_t count = 1, length;
    if (getArgs(env, info, &count, &arg, NULL, NULL) || !count ||
        getString(env, arg, NULL, 0, &length) || !length || length > 16383) return NULL;
    WCHAR *buffer = HeapAlloc(GetProcessHeap(), 0, (length + 1 + 32768) * sizeof(WCHAR));
    if (!buffer) return NULL;
    WCHAR *value = buffer + length + 1;
    if (!getString(env, arg, buffer, length + 1, &length)) {
        size_t n = readValue(HKEY_CURRENT_USER, buffer, value);
        if (!n) n = readValue(HKEY_LOCAL_MACHINE, buffer, value);
        if (n != SIZE_MAX) createString(env, value, n, &result);
    }
    HeapFree(GetProcessHeap(), 0, buffer);
    return result;
}

// Same protected DACL as the PowerShell fallback: one inheritable full
// control grant to the process user. Never merge existing explicit ACEs.
static bool protectDirectory(const WCHAR *path) {
    HANDLE token;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return false;
    union { TOKEN_USER user; BYTE bytes[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE]; } owner;
    DWORD size;
    BOOL read = GetTokenInformation(token, TokenUser, &owner, sizeof(owner), &size);
    CloseHandle(token);
    if (!read) return false;

    EXPLICIT_ACCESSW grant = {0};
    grant.grfAccessPermissions = FILE_ALL_ACCESS;
    grant.grfAccessMode = SET_ACCESS;
    grant.grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
    grant.Trustee.TrusteeForm = TRUSTEE_IS_SID;
    grant.Trustee.TrusteeType = TRUSTEE_IS_USER;
    grant.Trustee.ptstrName = (LPWSTR)owner.user.User.Sid;
    PACL acl = NULL;
    if (SetEntriesInAclW(1, &grant, NULL, &acl) != ERROR_SUCCESS) return false;

    // Check and update the same directory handle without following junctions.
    HANDLE dir = CreateFileW(path, READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
    BY_HANDLE_FILE_INFORMATION info;
    bool ok = dir != INVALID_HANDLE_VALUE && GetFileInformationByHandle(dir, &info) &&
        (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) &&
        !(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
        SetSecurityInfo(dir, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                        NULL, NULL, acl, NULL) == ERROR_SUCCESS;
    if (dir != INVALID_HANDLE_VALUE) CloseHandle(dir);
    LocalFree(acl);
    return ok;
}

static napi_value restrictDirectory(napi_env env, void *info) {
    napi_value arg, result = NULL;
    size_t count = 1, length;
    if (getArgs(env, info, &count, &arg, NULL, NULL) || !count ||
        getString(env, arg, NULL, 0, &length) || !length || length >= 32768) return NULL;
    WCHAR *path = HeapAlloc(GetProcessHeap(), 0, (length + 1) * sizeof(WCHAR));
    if (!path) return NULL;
    bool ok = !getString(env, arg, path, length + 1, &length) && wcslen(path) == length &&
              protectDirectory(path);
    HeapFree(GetProcessHeap(), 0, path);
    getBoolean(env, ok, &result);
    return result;
}

static bool bindJob(void) {
    // libuv's own jobs allow silent breakaway. Nest a job that doesn't, before
    // any tool starts. Only this process owns the unnamed, non-inheritable
    // handle. Leave it open for the OS to close on normal exit or hard kill.
    HANDLE job = CreateJobObjectW(NULL, NULL);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!job) return false;
    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)) ||
        !AssignProcessToJobObject(job, GetCurrentProcess())) {
        CloseHandle(job);
        return false;
    }
    return true;
}

__declspec(dllexport) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
    HMODULE host = GetModuleHandleW(NULL);
    set_property setProperty = (set_property)GetProcAddress(host, "napi_set_named_property");
    getBoolean = (get_bool)GetProcAddress(host, "napi_get_boolean");
    create_fn createFunction = (create_fn)GetProcAddress(host, "napi_create_function");
    createString = (create_str)GetProcAddress(host, "napi_create_string_utf16");
    getArgs = (get_args)GetProcAddress(host, "napi_get_cb_info");
    getString = (get_str)GetProcAddress(host, "napi_get_value_string_utf16");
    if (!setProperty) return exports;

    // A restrictive enclosing job must not disable registry reads, or vice versa.
    napi_value bound, reader;
    if (getBoolean && !getBoolean(env, bindJob(), &bound))
        setProperty(env, exports, "jobBound", bound);
    if (createFunction && createString &&
        !createFunction(env, "registryPath", 12, registryPath, NULL, &reader))
        setProperty(env, exports, "registryPath", reader);
    if (createFunction && createString && getArgs && getString &&
        !createFunction(env, "registryVariable", 16, registryVariable, NULL, &reader))
        setProperty(env, exports, "registryVariable", reader);
    if (createFunction && getBoolean && getArgs && getString &&
        !createFunction(env, "restrictDirectory", 17, restrictDirectory, NULL, &reader))
        setProperty(env, exports, "restrictDirectory", reader);
    return exports;
}
