#include <arpa/inet.h>
#include <fcntl.h>
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#ifndef DEFAULT_PROJECT_DIR
#define DEFAULT_PROJECT_DIR ""
#endif

#ifndef DEFAULT_PYTHON
#define DEFAULT_PYTHON ""
#endif

#define SERVER_PORT 8765

static int is_port_open(int port) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return 0;

    struct timeval tv = {0, 150000};
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)port);
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

    int ok = (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) == 0);
    close(fd);
    return ok;
}

static int find_python(char *out, size_t out_sz) {
    const char *env_py = getenv("BPA_PYTHON");
    if (env_py && env_py[0] && access(env_py, X_OK) == 0) {
        snprintf(out, out_sz, "%s", env_py);
        return 1;
    }

    const char *home = getenv("HOME");
    char conda_candidates[3][PATH_MAX];
    if (home && home[0]) {
        snprintf(conda_candidates[0], PATH_MAX, "%s/miniconda3/envs/python3/bin/python3", home);
        snprintf(conda_candidates[1], PATH_MAX, "%s/anaconda3/envs/python3/bin/python3", home);
        snprintf(conda_candidates[2], PATH_MAX, "%s/miniforge3/envs/python3/bin/python3", home);
        for (int i = 0; i < 3; i++) {
            if (access(conda_candidates[i], X_OK) == 0) {
                snprintf(out, out_sz, "%s", conda_candidates[i]);
                return 1;
            }
        }
    }

    if (DEFAULT_PYTHON[0] && access(DEFAULT_PYTHON, X_OK) == 0) {
        snprintf(out, out_sz, "%s", DEFAULT_PYTHON);
        return 1;
    }

    const char *fallbacks[] = {
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "/usr/bin/python3",
    };
    for (size_t i = 0; i < sizeof(fallbacks) / sizeof(fallbacks[0]); i++) {
        if (access(fallbacks[i], X_OK) == 0) {
            snprintf(out, out_sz, "%s", fallbacks[i]);
            return 1;
        }
    }
    return 0;
}

static void start_backend_if_needed(pid_t gui_pid) {
    if (is_port_open(SERVER_PORT)) {
        return;
    }

    const char *proj_dir = getenv("BPA_PROJECT_DIR");
    if (!proj_dir || !proj_dir[0]) {
        proj_dir = DEFAULT_PROJECT_DIR;
    }

    char server_script[PATH_MAX];
    snprintf(server_script, sizeof(server_script), "%s/server/app.py", proj_dir);
    if (access(server_script, R_OK) != 0) {
        return;
    }

    char py_bin[PATH_MAX];
    if (!find_python(py_bin, sizeof(py_bin))) {
        return;
    }

    pid_t child = fork();
    if (child == 0) {
        setsid();
        const char *old_path = getenv("PATH");
        char new_path[PATH_MAX * 2];
        snprintf(new_path, sizeof(new_path), "/opt/homebrew/bin:/usr/local/bin:%s",
                 old_path ? old_path : "/usr/bin:/bin");
        setenv("PATH", new_path, 1);

        int log_fd = open("/tmp/bpa-search-server.log", O_WRONLY | O_CREAT | O_TRUNC, 0644);
        if (log_fd >= 0) {
            dup2(log_fd, STDOUT_FILENO);
            dup2(log_fd, STDERR_FILENO);
            close(log_fd);
        }

        char pid_buf[32];
        snprintf(pid_buf, sizeof(pid_buf), "%d", (int)gui_pid);
        char *args[] = {py_bin, server_script, "--parent-pid", pid_buf, NULL};
        execv(py_bin, args);
        _exit(127);
    }

    // Wait up to 4 seconds for local HTTP server to become ready
    for (int i = 0; i < 100; i++) {
        if (is_port_open(SERVER_PORT)) {
            break;
        }
        usleep(40000);
    }
}

int main(int argc, char *argv[]) {
    (void)argc;
    start_backend_if_needed(getpid());

    char exe_path[PATH_MAX];
    uint32_t size = sizeof(exe_path);
    if (_NSGetExecutablePath(exe_path, &size) != 0) {
        return 1;
    }
    char real_exe[PATH_MAX];
    if (!realpath(exe_path, real_exe)) {
        snprintf(real_exe, sizeof(real_exe), "%s", exe_path);
    }

    char dir_copy[PATH_MAX];
    snprintf(dir_copy, sizeof(dir_copy), "%s", real_exe);
    char *dir = dirname(dir_copy);

    char real_bin[PATH_MAX];
    snprintf(real_bin, sizeof(real_bin), "%s/BPA-bin", dir);

    argv[0] = real_bin;
    execv(real_bin, argv);
    return 1;
}
