# Only interactive sessions join hcom. Utility commands keep their normal output.
connect=1
if [[ ! -t 0 || ! -t 1 || "${PI_SUBAGENT_CHILD:-}" == 1 ]]; then
  connect=0
fi
case "${1:-}" in
  install|remove|uninstall|update|list|config|auth|mcp) connect=0 ;;
esac
args=("$@")
for ((i=0; i<${#args[@]}; i++)); do
  case "${args[i]}" in
    --) break ;;
    -p|--print|-h|--help|-v|--version|--export|--list-models|--mode=json|--mode=rpc)
      connect=0
      ;;
    --mode)
      ((i+=1))
      [[ "${args[i]:-}" == text ]] || connect=0
      ;;
    --provider|--model|--api-key|--thinking|--models|--session|--session-id|--session-dir|-n|--name|--fork|-t|--tools|-xt|--exclude-tools|-e|--extension|--skill|--prompt-template|--theme|--use-theme|--system-prompt|--append-system-prompt|--tui-mode)
      ((i+=1))
      ;;
  esac
done
if ((connect)); then
  # The separator keeps Pi's --name and other options out of hcom's parser.
  exec @hcom@ pi --run-here -- "$@"
fi
unset "${!HCOM_@}"
exec @pi@ "$@"
