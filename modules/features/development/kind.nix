# kind clusters on the rootless Docker daemon.
# kind needs the cpuset cgroup controller in the user session, and mounts /lib/modules into every node.
_: {
  flake.modules.nixos.kind = {
    systemd.services."user@".serviceConfig.Delegate = "cpu cpuset io memory pids";

    # https://kind.sigs.k8s.io/docs/user/rootless/
    boot.kernelModules = ["ip6_tables" "ip6table_nat" "ip_tables" "iptable_nat"];

    # NixOS has no /lib; kind bind-mounts /lib/modules into each node container.
    systemd.tmpfiles.rules = ["L+ /lib/modules - - - - /run/booted-system/kernel-modules/lib/modules"];
  };

  flake.modules.homeManager.kind = {pkgs, ...}: {
    home.packages = [pkgs.kind];
  };
}
