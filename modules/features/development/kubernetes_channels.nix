_: {
  flake.modules.homeManager.kubernetes_channels = {pkgs, ...}: let
    pods = "kubectl get pods --no-headers -o custom-columns='NAMESPACE:.metadata.namespace,NAME:.metadata.name,STATUS:.status.phase'";
  in {
    programs.television = {
      extraPackages = [pkgs.kubectl];
      channels = {
        k8s-contexts = {
          metadata = {
            name = "k8s-contexts";
            description = "Inspect Kubernetes contexts without switching them";
            requirements = ["kubectl"];
          };
          source.command = "kubectl config get-contexts -o name";
          preview.command = "kubectl config get-contexts '{}'";
        };
        k8s-pods = {
          metadata = {
            name = "k8s-pods";
            description = "Inspect Kubernetes pods and logs";
            requirements = ["kubectl"];
          };
          source = {
            command = [
              {
                name = "Current namespace";
                run = pods;
              }
              {
                name = "All namespaces";
                run = "${pods} --all-namespaces";
              }
            ];
            output = "{0}/{1}";
          };
          preview.command = "kubectl describe pod -n '{0}' '{1}'";
          keybindings.ctrl-l = "actions:logs";
          actions.logs = {
            description = "Follow logs for the selected pod";
            command = "kubectl logs -f -n '{0}' '{1}'";
            mode = "execute";
          };
        };
      };
    };
  };
}
