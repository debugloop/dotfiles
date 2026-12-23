local golangci_config_files = {
  ".golangci.json",
  ".golangci.toml",
  ".golangci.yaml",
  ".golangci.yml",
}

return {
  -- kanagawa.nvim
  {
    config = function(opts)
      require("kanagawa").setup(opts)
      require("kanagawa").load("wave")
    end,
    opts = {
      theme = "wave",
      commentStyle = { italic = false },
      keywordStyle = { italic = false },
      variablebuiltinStyle = { italic = false },
      overrides = function(colors)
        local theme = colors.theme
        return {
          DiagnosticUnderlineHint = { undercurl = false, underdashed = true },
          DiagnosticUnderlineInfo = { undercurl = false, underdashed = true },
          DiagnosticUnderlineWarn = { undercurl = false, underdashed = true },
          DiagnosticUnderlineError = { undercurl = false, underdashed = true },
          -- dark completion
          Pmenu = { bg = theme.ui.bg_p1 },
          PmenuSel = { fg = "NONE", bg = theme.ui.bg_p2 },
          PmenuSbar = { bg = theme.ui.bg_p1 },
          PmenuThumb = { bg = theme.ui.bg_p2 },
          -- invisible window separator
          WinSeparator = { fg = theme.ui.nontext, bg = theme.ui.bg_gutter },
          -- nice tabline
          MiniTablineCurrent = { bg = theme.syn.fun, fg = theme.ui.bg },
          MiniTablineHidden = { link = "StatusLineNC" },
          MiniTablineVisible = { link = "StatusLineNC" },
          MiniTablineModifiedCurrent = { link = "MiniTablineCurrent" },
          MiniTablineModifiedHidden = { link = "MiniTablineHidden" },
          MiniTablineModifiedVisible = { link = "MiniTablineVisible" },
          -- visible MiniJump
          MiniJump = { link = "@comment.note" },
          -- document highlights
          LspReferenceRead = { bg = theme.diff.text },
          LspReferenceWrite = { bg = theme.diff.text, fg = theme.diag.warning, underline = false },
          LspReferenceText = { link = "None" },
          MiniDiffOverContext = { link = "Comment" },
        }
      end,
      colors = {
        theme = {
          wave = {
            ui = {
              bg_gutter = "#16161D", -- theme.ui.bg_m3
            },
          },
        },
      },
    },
  },

  -- blink.cmp
  {
    event = { "InsertEnter", "CmdlineEnter" },
    config = function(opts)
      require("blink.cmp").setup(opts)
    end,
    opts = {
      keymap = {
        preset = "none",
        ["<tab>"] = {
          function(cmp)
            local has_words_before = function()
              if vim.api.nvim_get_mode().mode == "c" then
                local line = vim.fn.getcmdline()
                local col = vim.fn.getcmdpos() - 1
                if col == 0 then
                  return false
                end
                return line:sub(col, col):match("%s") == nil
              end
              local col = vim.api.nvim_win_get_cursor(0)[2]
              if col == 0 then
                return false
              end
              local line = vim.api.nvim_get_current_line()
              return line:sub(col, col):match("%s") == nil
            end
            if has_words_before() then
              cmp.show_and_insert()
              return true
            end
          end,
          "fallback",
        },
        ["<left>"] = { "cancel", "fallback" },
        ["<down>"] = { "show_and_insert", "select_next", "fallback" },
        ["<up>"] = { "select_prev", "fallback" },
        ["<c-right>"] = { "show_and_insert", "select_and_accept", "fallback" },
        ["<right>"] = { "select_and_accept", "fallback" },
      },
      cmdline = {
        enabled = true,
        keymap = {
          preset = "inherit",
          ["<down>"] = {
            function(cmp)
              if cmp.is_visible() then
                return cmp.select_next()
              end
              local before = vim.fn.getcmdline()
              vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes("<Down>", true, false, true), "n", false)
              vim.schedule(function()
                local after = vim.fn.getcmdline()
                if after == before then
                  cmp.show()
                end
              end)
              return true
            end,
          },
        },
      },
      completion = {
        accept = {
          auto_brackets = { enabled = false },
        },
        documentation = {
          auto_show = true,
          auto_show_delay_ms = 50,
        },
        ghost_text = {
          enabled = true,
          show_without_selection = true,
        },
        list = {
          selection = {
            preselect = false,
            auto_insert = true,
          },
        },
        menu = {
          auto_show = false,
          draw = {
            treesitter = { "lsp" },
            components = {
              kind_icon = {
                ellipsis = false,
                text = function(ctx)
                  local kind_icon, _, _ = require("mini.icons").get("lsp", ctx.kind)
                  return kind_icon
                end,
                highlight = function(ctx)
                  local _, hl, _ = require("mini.icons").get("lsp", ctx.kind)
                  return hl
                end,
              },
            },
          },
          max_height = 16,
          scrollbar = false,
        },
        trigger = {
          show_in_snippet = false,
          show_on_insert_on_trigger_character = false,
        },
      },
      signature = {
        enabled = true,
        trigger = { show_on_insert = true },
        window = { direction_priority = { "s", "n" } },
      },
      sources = {
        default = { "lsp", "path", "snippets", "buffer", "lazydev" },
        providers = {
          lsp = {
            fallbacks = { "lazydev" },
            score_offset = 20,
          },
          lazydev = { name = "LazyDev", module = "lazydev.integrations.blink" },
          snippets = {
            enabled = function(ctx)
              if ctx == nil then
                return true
              end
              return ctx.trigger.kind ~= vim.lsp.protocol.CompletionTriggerKind.TriggerCharacter
            end,
          },
        },
      },
    },
  },

  -- diffbandit.nvim
  {
    opts = {
      diff = {
        ignore_whitespace = true,
      },
      navigation = {
        confirm_file_boundary = false,
      },
      ui = {
        connector_width = 14,
        connector_max_width = 14,
        overview = {
          enabled = false,
        },
        kitty = {
          divider_width = 1.45 * 1.5,
        },
      },
      actions = {
        staged_indicator = {
          unstaged = " ",
          staged = " ",
        },
      },
      review = {
        keys = {
          comment = "<leader>a",
          suggestion = "<leader>Ac",
          inbox = "<leader>Al",
          submit = "<leader>As",
        },
        on_submit = function(review, done)
          require("diff_review").submit_native(review, done)
        end,
      },
      git = {
        staging = false,
        panel = {
          commit_height = 1,
        },
      },
    },
    config = function(opts)
      local diffbandit = require("diffbandit")
      diffbandit.setup(opts)
      require("diff_review").setup()
      local state = require("diffbandit.state")
      local saved_buffers, saved_windows = {}, {}
      local saved_showtabline

      -- Copy a reference for the current line or visual selection.
      local function copy_diff_reference()
        local line = vim.fn.line(".")
        local anchor = vim.fn.mode():match("^[vV\022]") and vim.fn.line("v") or line
        diffbandit.copy_reference(math.min(line, anchor), math.max(line, anchor))
      end

      -- Keep the normal hunk navigation, but after a file transition land on
      -- the destination hunk instead of the top of the file.
      local function bind_hunk_navigation(host, buf, in_panel)
        if not (host.file_queue and host.view and buf and vim.api.nvim_buf_is_valid(buf)) then
          return
        end
        local changed = false
        for key, direction in pairs({ ["]c"] = "next", ["[c"] = "prev" }) do
          local desc = "DiffBandit: " .. (direction == "next" and "Next" or "Previous") .. " hunk across files"
          local current = vim.api.nvim_buf_call(buf, function()
            return vim.fn.maparg(key, "n", false, true)
          end)
          if current.desc ~= desc then
            local function move()
              local index = host.file_queue_index
              if in_panel then
                require("diffbandit.panel").navigate_change(host, direction)
              elseif direction == "next" then
                host:goto_next_chunk()
              else
                host:goto_prev_chunk()
              end
              if not host.disposed and host.file_queue_index ~= index and #host.view.chunks > 0 then
                host:goto_chunk(direction == "next" and 1 or #host.view.chunks)
                if in_panel then
                  require("diffbandit.panel").focus_nav(host)
                end
              end
            end
            local map_opts = { desc = desc, nowait = true, silent = true }
            if in_panel then
              vim.keymap.set("n", key, move, vim.tbl_extend("force", map_opts, { buffer = buf }))
            else
              host:set_buffer_keymap("n", buf, key, move, map_opts)
            end
            changed = true
          end
        end
        local clue = package.loaded["mini.clue"]
        if changed and clue then
          clue.ensure_buf_triggers(buf)
        end
      end

      -- Switch between inline diagnostic lines and a popup.
      local function use_diagnostic_float(buf, enabled)
        if (vim.b[buf].diffbandit_diagnostic_float == true) ~= enabled then
          vim.b[buf].diffbandit_diagnostic_float = enabled
          vim.diagnostic.show(nil, buf)
        end
      end

      -- Apply review settings in DiffBandit tabs and restore them outside.
      local function update()
        local mini = package.loaded["mini.diff"]
        local tab = vim.api.nvim_get_current_tabpage()
        if not diffbandit.is_running({ tab = tab, panel = true }) then
          use_diagnostic_float(vim.api.nvim_get_current_buf(), false)
          for buf, saved in pairs(saved_buffers) do
            if vim.api.nvim_buf_is_valid(buf) then
              vim.b[buf].minidiff_disable = saved.disabled
              if mini and saved.enabled and vim.api.nvim_buf_is_loaded(buf) then
                mini.enable(buf)
                if saved.overlay then
                  mini.toggle_overlay(buf)
                end
              end
            end
          end
          for win, saved in pairs(saved_windows) do
            if vim.api.nvim_win_is_valid(win) then
              vim.wo[win].statuscolumn = saved.statuscolumn
            end
          end
          if saved_showtabline ~= nil then
            vim.o.showtabline = saved_showtabline
            saved_showtabline = nil
          end
          saved_buffers, saved_windows = {}, {}
          return
        end

        -- Hide the tabline and status columns. Disable mini.diff during review.
        if saved_showtabline == nil then
          saved_showtabline = vim.o.showtabline
        end
        vim.o.showtabline = 0
        for _, win in ipairs(vim.api.nvim_tabpage_list_wins(tab)) do
          if saved_windows[win] == nil then
            saved_windows[win] = {
              statuscolumn = vim.wo[win].statuscolumn,
            }
          end
          vim.wo[win].statuscolumn = ""
          local buf = vim.api.nvim_win_get_buf(win)
          if not saved_buffers[buf] then
            local data = mini and mini.get_buf_data(buf)
            saved_buffers[buf] = {
              disabled = vim.b[buf].minidiff_disable,
              enabled = data ~= nil,
              overlay = data and data.overlay,
            }
          end
          vim.b[buf].minidiff_disable = true
          if mini then
            mini.disable(buf)
          end
        end

        -- Apply source-pane settings only while the pane shows its diff buffer.
        local session_host = state.sessions[tab]
        if session_host and (session_host.connector_win or session_host.result_win) then
          for _, side in ipairs({ "left", "right", "local", "result", "remote" }) do
            local win, buf = session_host[side .. "_win"], session_host[side .. "_buf"]
            if win and buf and vim.api.nvim_win_is_valid(win) and vim.api.nvim_win_get_buf(win) == buf then
              use_diagnostic_float(buf, true)
              if side == "left" or side == "right" then
                bind_hunk_navigation(session_host, buf, false)
              end
              if
                diffbandit.copy_reference
                and session_host.source_reference
                and (side == "left" or side == "right")
              then
                local map_opts = { desc = "Copy diff reference" }
                session_host:set_buffer_keymap("n", buf, "gy", copy_diff_reference, map_opts)
                session_host:set_buffer_keymap("x", buf, "gy", copy_diff_reference, map_opts)
              end
              local wo = vim.wo[win]
              -- Restore pane options if a Snacks preview reset them.
              if wo.number or wo.relativenumber then
                local session_layout = package.loaded["diffbandit.session.layout"]
                if side == "right" and session_host.connector_win and session_layout then
                  local wrap = wo.wrap
                  session_layout.apply_right_source_window_options(session_host)
                  wo.wrap = wrap
                else
                  wo.number = false
                  wo.relativenumber = false
                end
              end
              -- Set the wrap default on buffer changes, not on every update.
              if vim.w[win].diffbandit_wrap_buf ~= buf then
                wo.wrap = vim.go.wrap
                vim.w[win].diffbandit_wrap_buf = buf
              end
            end
          end
        end

        -- Use arrows for files and Page Up or Page Down for hunks in the sidebar.
        for _, hosts in ipairs({ state.sessions, state.panels }) do
          local host = hosts[tab]
          if host and host.panel and host.panel.nav_buf then
            local buf = host.panel.nav_buf
            bind_hunk_navigation(host, buf, true)
            if host.panel.mode == "review" then
              bind_hunk_navigation(host, host.panel.commit_buf, true)
            end
            vim.keymap.set("n", "<Down>", "j", { buffer = buf, remap = true, desc = "Next file" })
            vim.keymap.set("n", "<Up>", "k", { buffer = buf, remap = true, desc = "Previous file" })
            vim.keymap.set("n", "<PageDown>", "]c", { buffer = buf, remap = true, desc = "Next hunk" })
            vim.keymap.set("n", "<PageUp>", "[c", { buffer = buf, remap = true, desc = "Previous hunk" })
          end
        end
      end

      local group = vim.api.nvim_create_augroup("diffbandit_windows", { clear = true })
      -- The review workbench exposes its editable buffers after creating them.
      -- Keep our personal prose editing and confirmation preferences here.
      vim.api.nvim_create_autocmd("User", {
        group = group,
        pattern = "DiffBanditReviewInput",
        callback = function(event)
          local data = event.data
          local buf, win = data.buf, data.win
          vim.b[buf].completion = false
          vim.bo[buf].textwidth = 0
          vim.bo[buf].wrapmargin = 0
          vim.bo[buf].formatoptions = vim.bo[buf].formatoptions:gsub("[tc]", "")
          if vim.fn.exists("+autocomplete") == 1 then
            vim.bo[buf].autocomplete = false
          end
          local save = vim.api.nvim_buf_call(buf, function()
            return vim.fn.maparg("<C-s>", "i", false, true).callback
          end)
          if save then
            local function confirm()
              save()
              if not vim.api.nvim_win_is_valid(win) then
                vim.cmd.stopinsert()
              end
            end
            local map_opts = { buffer = buf, nowait = true, silent = true }
            vim.keymap.set({ "n", "i" }, "<C-s>", confirm, map_opts)
            if data.local_review then
              vim.keymap.set({ "n", "i" }, "<CR>", confirm, map_opts)
              for _, key in ipairs({ "<S-CR>", "<C-j>" }) do
                vim.keymap.set("i", key, "<CR>", map_opts)
              end
              local action = data.kind == "summary" and "submit" or "save"
              vim.api.nvim_win_set_config(win, {
                footer = " Enter: " .. action .. " · Shift-Enter: newline · q / Esc (normal): cancel ",
                footer_pos = "center",
              })
            end
          end
          if data.kind == "suggestion" then
            vim.cmd.startinsert()
          else
            vim.api.nvim_win_set_cursor(win, { vim.api.nvim_buf_line_count(buf), 0 })
            vim.cmd("startinsert!")
          end
        end,
      })
      -- Show diagnostics after a pause without replacing an open LSP hover.
      vim.api.nvim_create_autocmd("CursorHold", {
        group = group,
        callback = function(event)
          local preview = vim.b[event.buf].lsp_floating_preview
          if vim.b[event.buf].diffbandit_diagnostic_float and not (preview and vim.api.nvim_win_is_valid(preview)) then
            vim.diagnostic.open_float({ scope = "line", focusable = false, max_width = 72 })
          end
        end,
      })
      -- A hidden Pi terminal cannot answer the graphics probe until it attaches.
      vim.api.nvim_create_autocmd("VimResized", {
        group = group,
        callback = vim.schedule_wrap(function()
          if vim.env.PI_ALT_TERMINAL ~= "1" then
            return
          end
          local detect = package.loaded["diffbandit.kitty.detect"]
          if not detect or detect.requested_mode(opts) ~= "auto" then
            return
          end
          local status, reason = detect.status()
          if status == "cells" and reason == "probe timed out" then
            detect._reprobe_for_test()
          end
        end),
      })
      -- Update review settings after buffer, tab, and window events settle.
      vim.api.nvim_create_autocmd({ "BufEnter", "BufWinEnter", "TabEnter", "TabClosed", "WinClosed" }, {
        group = group,
        callback = vim.schedule_wrap(update),
      })
      vim.api.nvim_create_autocmd("User", {
        group = group,
        pattern = { "DiffBanditSessionOpen", "DiffBanditFileChanged", "DiffBanditQueueChanged" },
        callback = vim.schedule_wrap(update),
      })

      -- Start a review only when Neovim opens without a file or command.
      local no_files = vim.fn.argc() == 0
      for _, arg in ipairs(vim.v.argv) do
        if arg == "-c" or arg == "-S" or arg:sub(1, 1) == "+" then
          no_files = false
          break
        end
      end
      local stdin_read = false
      vim.api.nvim_create_autocmd("StdinReadPre", {
        group = group,
        once = true,
        callback = function()
          stdin_read = true
        end,
      })
      vim.api.nvim_create_autocmd("VimEnter", {
        group = group,
        once = true,
        callback = function()
          if not no_files or stdin_read or vim.env.DIFFBANDIT_ERRFILE or #vim.api.nvim_list_uis() == 0 then
            return
          end
          vim.schedule(function()
            if vim.api.nvim_buf_get_name(0) ~= "" or vim.bo.modified or vim.bo.buftype ~= "" then
              return
            end
            local root = require("diffbandit.git").find_root(vim.fn.getcwd())
            if not root then
              return
            end
            -- Use the merge base from git base when available.
            local args = {}
            local base = vim.system({ "git", "base" }, { cwd = root, text = true }):wait()
            if base.code == 0 and vim.trim(base.stdout) ~= "" then
              local merge_base = vim
                .system({ "git", "merge-base", vim.trim(base.stdout), "HEAD" }, { cwd = root, text = true })
                :wait()
              if merge_base.code == 0 and vim.trim(merge_base.stdout) ~= "" then
                args = { vim.trim(merge_base.stdout) }
              end
            end
            local host, err = diffbandit.launch(args, { quit_on_close = true })
            if host and host.goto_chunk then
              local focused_win = vim.api.nvim_get_current_win()
              host:goto_chunk(1)
              vim.api.nvim_set_current_win(focused_win)
            end
            if not host then
              vim.notify(err or "Cannot open Diffbandit.", vim.log.levels.INFO)
            end
          end)
        end,
      })
      vim.schedule(update)
    end,
  },

  -- conform.nvim
  {
    defer = true,
    config = function(opts)
      local conform = require("conform")
      conform.setup(opts)
      vim.api.nvim_create_user_command("Format", function()
        conform.format({
          async = false,
          timeout_ms = 5000,
          lsp_format = "fallback",
        })
      end, {
        desc = "Format the current buffer",
      })
    end,
    opts = {
      formatters_by_ft = {
        css = { "prettier" },
        go = function(bufnr)
          local filename = vim.api.nvim_buf_get_name(bufnr)
          local config = vim.fs.find(golangci_config_files, {
            path = vim.fs.dirname(filename),
            upward = true,
          })[1]
          if config then
            return { "golangci-lint" }
          end
          return { "gofumpt", "goimports", "goimports-reviser" }
        end,
        html = { "prettier" },
        http = { "kulala-fmt" },
        javascript = { "prettier" },
        lua = { "stylua" },
        nix = { "alejandra" },
        rust = { "rustfmt" },
        templ = { "templ" },
        ["*"] = function(bufnr)
          if vim.fn.getbufvar(bufnr, "&filetype") == "terraform" then
            return {}
          end
          return { "trim_whitespace" }
        end,
      },
      formatters = {
        ["golangci-lint"] = {
          cwd = require("conform.util").root_file(golangci_config_files),
        },
        prettier = {
          prepend_args = { "--tab-width", "4" },
        },
      },
    },
  },

  -- lazydev.nvim
  {
    ft = "lua",
    config = function(_)
      require("lazydev").setup({
        integrations = { lspconfig = false },
      })
    end,
  },

  -- layers.nvim
  {
    config = function(_)
      require("layers").setup({})
    end,
  },

  {
    ft = "go",
    config = function(opts)
      require("dap-view").setup(opts)
    end,
    opts = {
      winbar = {
        sections = { "watches", "scopes", "breakpoints", "threads", "repl" },
      },
      windows = {
        terminal = {
          hide = { "go" },
        },
      },
    },
  },

  -- nvim-dap
  {
    ft = "go",
    config = function(opts)
      require("dap-view").setup()
      local dap = require("dap")
      dap.adapters = opts.adapters
      dap.configurations = opts.configurations
      -- ui tweaks
      vim.fn.sign_define("DapBreakpoint", { text = "●" })
      vim.fn.sign_define("DapBreakpointCondition", { text = "◆" })
      vim.fn.sign_define("DapBreakpointRejected", { text = "◌" })
      vim.fn.sign_define("DapStopped", {
        text = "",
        linehl = "debugPC",
      })
      -- debug mode map overlay (Layers global set by layers-nvim in start/)
      DEBUG_MODE = Layers.mode.new("Debug Mode")
      DEBUG_MODE:auto_show_help()
      DEBUG_MODE:add_hook(function(_)
        vim.cmd("redrawstatus")
      end)
      dap.listeners.after.event_initialized["custom_maps"] = function()
        DEBUG_MODE:activate()
      end
      dap.listeners.before.event_terminated["custom_maps"] = function()
        DEBUG_MODE:deactivate()
      end
      dap.listeners.before.event_exited["custom_maps"] = function()
        DEBUG_MODE:deactivate()
      end
      DEBUG_MODE:keymaps({
        n = {
          {
            "e",
            function()
              require("dap-view").toggle(true)
            end,
            { desc = "open dap-view" },
          },
          {
            "n",
            function()
              dap.step_over()
            end,
            { desc = "step forward" },
          },
          {
            "N",
            function()
              dap.step_back()
            end,
            { desc = "step backward" },
          },
          {
            "t",
            function()
              require("dap.ui.widgets").centered_float(require("dap.ui.widgets").threads)
            end,
            { desc = "threads" },
          },
          {
            "v",
            function()
              require("dap.ui.widgets").centered_float(require("dap.ui.widgets").scopes)
            end,
            { desc = "variables" },
          },
          {
            "J",
            function()
              require("dap.ui.widgets").centered_float(require("dap.ui.widgets").expression)
            end,
            { desc = "hover value" },
          },
          {
            "b",
            function()
              dap.toggle_breakpoint()
            end,
            { desc = "toggle breakpoint" },
          },
          {
            "B",
            function()
              local cond = vim.fn.input("Breakpoint condition: ")
              dap.set_breakpoint(cond, nil, nil)
            end,
            { desc = "conditional break" },
          },
          {
            "c",
            function()
              dap.continue()
            end,
            { desc = "continue" },
          },
          {
            "C",
            function()
              dap.reverse_continue()
            end,
            { desc = "reverse continue" },
          },
          {
            ".",
            function()
              dap.run_to_cursor()
            end,
            { desc = "run to cursor" },
          },
          {
            "i",
            function()
              dap.step_into()
            end,
            { desc = "step into" },
          },
          {
            "o",
            function()
              dap.step_out()
            end,
            { desc = "step out" },
          },
          {
            "d",
            function()
              dap.down()
            end,
            { desc = "frame down" },
          },
          {
            "u",
            function()
              dap.up()
            end,
            { desc = "frame up" },
          },
          {
            "f",
            function()
              require("dap.ui.widgets").centered_float(require("dap.ui.widgets").frames)
            end,
            { desc = "frames" },
          },
          {
            "<esc>",
            function()
              DEBUG_MODE:deactivate()
            end,
            { desc = "exit" },
          },
          {
            "r",
            function()
              dap.restart()
            end,
            { desc = "restart" },
          },
          {
            "q",
            function()
              require("dap-view").close(true)
              dap.listeners.after.event_stopped["refresh_expr"] = nil
              vim.cmd("pclose")
              dap.terminate()
              dap.repl.close()
            end,
            { desc = "quit" },
          },
          {
            "Q",
            function()
              require("dap-view").close(true)
              dap.listeners.after.event_stopped["refresh_expr"] = nil
              vim.cmd("pclose")
              dap.terminate()
              dap.repl.close()
              dap.clear_breakpoints()
            end,
            { desc = "quit and clear" },
          },
        },
      })
      -- keymaps
      vim.keymap.set("n", "<leader>d", function()
        if dap.session() ~= nil then
          DEBUG_MODE:activate()
          return
        end
        if #require("dap.breakpoints").to_qf_list(require("dap.breakpoints").get()) == 0 then
          dap.toggle_breakpoint()
        end
        local ok, inTestfile, testName = pcall(SurroundingTestName)
        if ok and inTestfile then
          if testName ~= "" then
            dap.run({
              type = "go",
              name = testName,
              request = "launch",
              mode = "test",
              program = "./" .. vim.fn.fnamemodify(vim.fn.expand("%:.:h"), ":r"),
              args = { "-test.run", "^" .. testName .. "$" },
              buildFlags = "-tags=unit,integration,e2e",
            })
          else
            dap.run(dap.configurations.go[1])
          end
          return
        end
        dap.run_last()
        if dap.session() ~= nil then
          return
        end
        dap.continue()
      end, { desc = "auto launch (preference: test function > test file > last > ask)" })
      vim.keymap.set("n", "<leader>D", function()
        dap.continue()
      end, { desc = "continue or start fresh session" })
      vim.keymap.set("n", "<leader>sb", function()
        dap.list_breakpoints()
        vim.cmd.cwindow()
      end, { desc = "list breakpoints" })
      vim.keymap.set("n", "<leader>b", function()
        dap.toggle_breakpoint()
      end, { desc = "toggle breakpoint" })
      vim.keymap.set("n", "<leader>B", function()
        dap.clear_breakpoints()
      end, { desc = "clear all breakpoints" })
    end,
    opts = {
      adapters = {
        go = {
          type = "server",
          port = 2345,
          executable = {
            command = "dlv",
            args = { "dap", "-l", "127.0.0.1:2345" },
          },
          options = {
            initialize_timeout_sec = 20,
          },
        },
      },
      configurations = {
        go = {
          {
            type = "go",
            name = "tests",
            request = "launch",
            showLog = true,
            mode = "test",
            program = "./${relativeFileDirname}",
            buildFlags = "-tags=unit,integration,e2e",
          },
          {
            type = "go",
            name = "main",
            request = "launch",
            showLog = true,
            program = "${fileDirname}",
          },
          {
            type = "go",
            name = "main (with args)",
            request = "launch",
            showLog = true,
            program = "${fileDirname}",
            args = function()
              local args = {}
              vim.ui.input({ prompt = "args: " }, function(input)
                args = vim.split(input or "", " ")
              end)
              return args
            end,
          },
          {
            type = "go",
            name = "attach",
            mode = "local",
            request = "attach",
            showLog = true,
            processId = function()
              return require("dap.utils").pick_process()
            end,
          },
          {
            type = "go",
            name = "remote",
            mode = "remote",
            request = "attach",
            showLog = true,
            connect = { host = "127.0.0.1", port = "2345" },
          },
          {
            type = "go",
            name = "container",
            mode = "remote",
            request = "attach",
            showLog = true,
            connect = { host = "127.0.0.1", port = "2345" },
            substitutePath = {
              { from = vim.fn.getcwd(), to = "/app" },
            },
          },
        },
      },
    },
  },

  -- nvim-lint
  {
    defer = true,
    config = function(opts)
      require("lint").linters_by_ft = opts
      vim.api.nvim_create_autocmd({ "BufWritePost" }, {
        callback = function()
          require("lint").try_lint()
        end,
      })
      vim.api.nvim_create_user_command("Lint", function()
        vim.cmd.write()
      end, {
        desc = "Save the current file and run its linters",
      })
    end,
    opts = {
      bash = { "shellcheck" },
      go = { "golangcilint" },
      markdown = { "proselint" },
      text = { "proselint" },
      nix = { "nix" },
    },
  },

  -- nvim-spider
  {
    defer = true,
    config = function(_)
      vim.keymap.set({ "n", "o", "x" }, "w", "<cmd>lua require('spider').motion('w')<cr>")
      vim.keymap.set({ "n", "o", "x" }, "e", "<cmd>lua require('spider').motion('e')<cr>")
      vim.keymap.set({ "n", "o", "x" }, "b", "<cmd>lua require('spider').motion('b')<cr>")
    end,
  },

  -- nvim-tree-pairs
  {
    defer = true,
    config = function(_)
      require("tree-pairs").setup()
    end,
  },

  -- snacks.nvim: main setup + words/toggles
  {
    defer = true,
    config = function(opts)
      require("snacks").setup(opts)
      if vim.bo.filetype == "markdown" then
        vim.opt_local.statuscolumn = ""
      end
      vim.print = require("snacks").debug.inspect
      vim.api.nvim_create_autocmd("User", {
        pattern = "MiniFilesActionRename",
        callback = function(event)
          require("snacks").rename.on_rename_file(event.data.from, event.data.to)
        end,
      })
      vim.keymap.set("n", "<leader>ob", function()
        Snacks.toggle.option("background", { on = "light", off = "dark" }):toggle()
      end, { desc = "toggle background" })
      vim.keymap.set("n", "<leader>od", function()
        Snacks.toggle.diagnostics():toggle()
      end, { desc = "toggle diagnostics" })
      vim.keymap.set("n", "<leader>oD", function()
        Snacks.toggle.dim():toggle()
      end, { desc = "toggle dimming" })
      vim.keymap.set("n", "<leader>oi", function()
        local toggle = Snacks.toggle.get("indentscope")
        if not toggle then
          toggle = Snacks.toggle.new({
            id = "indentscope",
            name = "indentscope",
            get = function()
              return not vim.g.miniindentscope_disable
            end,
            set = function(state)
              vim.g.miniindentscope_disable = not state
            end,
          })
        end
        toggle:toggle()
      end, { desc = "toggle indentscope" })
      vim.keymap.set("n", "<leader>ol", function()
        Snacks.toggle.option("list"):toggle()
      end, { desc = "toggle list" })
      vim.keymap.set("n", "<leader>on", function()
        Snacks.toggle.option("number"):toggle()
      end, { desc = "toggle number" })
      vim.keymap.set("n", "<leader>op", function()
        local toggle = Snacks.toggle.get("pairs")
        if not toggle then
          toggle = Snacks.toggle.new({
            id = "pairs",
            name = "pairs",
            get = function()
              return not vim.g.minipairs_disable
            end,
            set = function(state)
              vim.g.minipairs_disable = not state
            end,
          })
        end
        toggle:toggle()
      end, { desc = "toggle auto pairs" })
      local auto_relative_numbers = false
      local function update_relative_numbers(event)
        local insert_mode = vim.fn.mode():sub(1, 1) == "i"
        if event and event.event == "InsertEnter" then
          insert_mode = true
        elseif event and event.event == "InsertLeave" then
          insert_mode = false
        end
        for _, win in ipairs(vim.api.nvim_list_wins()) do
          local buf = vim.api.nvim_win_get_buf(win)
          vim.wo[win].relativenumber = auto_relative_numbers
            and not insert_mode
            and vim.wo[win].number
            and vim.bo[buf].buftype == ""
            and vim.bo[buf].buflisted
            and vim.api.nvim_buf_get_name(buf) ~= ""
        end
      end
      local number_group = vim.api.nvim_create_augroup("auto_relative_numbers", { clear = true })
      vim.api.nvim_create_autocmd({ "InsertEnter", "InsertLeave", "BufEnter", "WinEnter" }, {
        group = number_group,
        callback = update_relative_numbers,
      })
      vim.api.nvim_create_autocmd("OptionSet", {
        group = number_group,
        pattern = "number",
        callback = update_relative_numbers,
      })
      Snacks.toggle
        .new({
          id = "auto_relative_numbers",
          name = "Automatic relative numbers",
          get = function()
            return auto_relative_numbers
          end,
          set = function(enabled)
            auto_relative_numbers = enabled
            update_relative_numbers()
          end,
        })
        :map("<leader>or")
      vim.keymap.set("n", "<leader>oS", function()
        Snacks.toggle.option("spell"):toggle()
      end, { desc = "toggle spell" })
      vim.keymap.set("n", "<leader>ot", function()
        Snacks.toggle.treesitter():toggle()
      end, { desc = "toggle treesitter" })
      vim.keymap.set("n", "<leader>ov", function()
        local toggle = Snacks.toggle.get("virtualedit")
        if not toggle then
          toggle = Snacks.toggle.new({
            id = "virtualedit",
            name = "virtualedit",
            get = function()
              return vim.o.virtualedit == "all"
            end,
            set = function(state)
              vim.opt.virtualedit = state and "all" or "block"
            end,
          })
        end
        toggle:toggle()
      end, { desc = "toggle virtualedit" })
      vim.keymap.set("n", "<leader>ow", function()
        Snacks.toggle.option("wrap"):toggle()
      end, { desc = "toggle wrap" })
      vim.keymap.set("n", "<leader>ox", function()
        Snacks.toggle.option("cursorcolumn"):toggle()
      end, { desc = "toggle cursorcolumn" })
      vim.keymap.set("n", "<leader>oz", function()
        Snacks.toggle.zen():toggle()
      end, { desc = "toggle zen mode" })
    end,
    opts = {
      bigfile = { enabled = true },
      notifier = {
        enabled = true,
        style = "minimal",
        top_down = false,
        width = { min = 20, max = 0.4 },
      },
      gitbrowse = {
        notify = false,
        open = function(url)
          vim.fn.setreg("+", url, "v")
        end,
      },
      input = {
        enabled = true,
        win = {
          keys = {
            i_esc = { "<Esc>", { "cancel" }, mode = "i", expr = false },
          },
          -- Replace the default prompt interrupt handler after Snacks sets it.
          on_win = function(win)
            vim.schedule(function()
              if win:buf_valid() then
                vim.fn.prompt_setinterrupt(win.buf, vim.cmd.stopinsert)
              end
            end)
          end,
        },
      },
      image = { enabled = true },
      picker = {
        layout = {
          preset = function()
            return vim.o.columns >= 120 and "ivy" or "vertical"
          end,
        },
        layouts = {
          buffers = {
            layout = {
              backdrop = false,
              width = 0.5,
              min_width = 80,
              height = 0.8,
              min_height = 30,
              box = "vertical",
              border = true,
              title = "{title} {live} {flags}",
              title_pos = "center",
              { win = "input", height = 1, border = "bottom" },
              { win = "list", border = "none" },
              { win = "preview", title = "{preview}", height = 0.7, border = "top" },
            },
          },
          bqflike = {
            layout = {
              position = "bottom",
              box = "vertical",
              width = 0,
              height = 0.5,
              title = " {source}",
              title_pos = "left",
              { win = "preview", height = 0.6 },
              { win = "list", border = "top" },
              { win = "input", height = 1, border = "none" },
            },
          },
        },
        ui_select = true,
        win = {
          input = {
            keys = {
              ["<Esc>"] = { "cancel", mode = { "i", "n" } },
              ["<C-c>"] = { "<Esc>", mode = "i", expr = true, desc = "Enter Normal mode" },
              ["<c-space>"] = { "cycle_win", mode = { "i", "n" } },
              ["<right>"] = { "focus_preview", mode = { "i", "n" } },
              ["<pageup>"] = { "preview_scroll_up", mode = { "i", "n" } },
              ["<pagedown>"] = { "preview_scroll_down", mode = { "i", "n" } },
            },
          },
          list = {
            keys = {
              ["<c-space>"] = "cycle_win",
            },
          },
          preview = {
            keys = {
              ["<c-space>"] = "cycle_win",
              ["<left>"] = "focus_input",
            },
          },
        },
      },
      quickfile = { enabled = true },
      scroll = { enabled = false },
      statuscolumn = { enabled = true },
      styles = {
        zen = { backdrop = { transparent = false } },
      },
      toggle = { which_key = false },
      words = { enabled = true },
    },
  },

  -- snacks.nvim: picker keymaps
  {
    defer = true,
    config = function(_)
      vim.keymap.set("n", "z=", function()
        require("snacks").picker.spelling()
      end, { desc = "spell suggest" })
      vim.keymap.set("n", "-", function()
        Snacks.picker.explorer({})
      end, { desc = "Tree" })
      vim.keymap.set("n", "<leader>u", function()
        Snacks.picker.undo({})
      end, { desc = "Undo" })
      vim.keymap.set("n", "<leader>f", function()
        require("snacks").picker.files()
      end, { desc = "find files" })
      vim.keymap.set("n", "<leader>F", function()
        require("snacks").picker.smart()
      end, { desc = "find more files smartly" })
      vim.keymap.set("n", "<leader>t", function()
        Snacks.picker.buffers({
          current = false,
          layout = "buffers",
          auto_confirm = true,
          win = { input = { keys = { ["<c-space>"] = { "cancel", mode = { "i", "n" } } } } },
        })
      end, { desc = "Buffers" })
      vim.keymap.set("n", "<leader>:", function()
        Snacks.picker.command_history({})
      end, { desc = "Command History" })
      vim.keymap.set("n", "<leader>/", function()
        Snacks.picker.grep()
      end, { desc = "Grep" })
      vim.keymap.set({ "n", "x" }, "<leader>*", function()
        require("snacks").picker.grep_word({})
      end, { desc = "grep word" })
      vim.keymap.set("n", '<leader>s"', function()
        Snacks.picker.registers()
      end, { desc = "Registers" })
      vim.keymap.set("n", "<leader>sa", function()
        Snacks.picker.autocmds()
      end, { desc = "Autocmds" })
      vim.keymap.set("n", "<leader>sd", function()
        Snacks.picker.diagnostics({})
      end, { desc = "Diagnostics" })
      vim.keymap.set("n", "<leader>sh", function()
        Snacks.picker.help()
      end, { desc = "Help Pages" })
      vim.keymap.set("n", "<leader>sp", function()
        Snacks.picker.pickers()
      end, { desc = "Pickers" })
      vim.keymap.set("n", "<leader>sH", function()
        Snacks.picker.highlights()
      end, { desc = "Highlights" })
      vim.keymap.set("n", "<leader>si", function()
        Snacks.picker.icons()
      end, { desc = "Icons" })
      vim.keymap.set("n", "<leader>sk", function()
        Snacks.picker.keymaps()
      end, { desc = "Keymaps" })
      vim.keymap.set("n", "<leader>sM", function()
        Snacks.picker.man()
      end, { desc = "Man Pages" })
      vim.keymap.set("n", "<leader>sm", function()
        Snacks.picker.marks()
      end, { desc = "Marks" })
      vim.keymap.set("n", "<leader>sr", function()
        Snacks.picker.recent()
      end, { desc = "Recent" })
      vim.keymap.set("n", "<leader><leader>", function()
        Snacks.picker.resume({})
      end, { desc = "Same Search again" })
      vim.keymap.set("n", "<leader>ss", function()
        Snacks.picker.resume({})
      end, { desc = "Resume" })
    end,
  },

  -- snacks.nvim: git keymaps
  {
    defer = true,
    config = function(_)
      vim.keymap.set("n", "<leader>gp", function()
        require("snacks").picker.gh_pr()
      end, { desc = "Show GitHub Pull Requests" })
      vim.keymap.set("n", "<leader>gd", function()
        require("snacks").picker.git_diff()
      end, { desc = "Show Git Diff" })
      vim.keymap.set("n", "<leader>gb", function()
        require("snacks").picker.git_log_line()
      end, { desc = "Show Git Blame" })
      vim.keymap.set("n", "<leader>gB", function()
        require("snacks").picker.git_branches()
      end, { desc = "Show Git Branches" })
      vim.keymap.set({ "n", "x" }, "gy", function()
        require("snacks").gitbrowse({ branch = require("mini.git").get_buf_data(0).head })
      end, { desc = "Copy Git URL" })
      vim.keymap.set("n", "<leader>gl", function()
        Snacks.picker.git_log()
      end, { desc = "Git Log" })
      vim.keymap.set("n", "<leader>gL", function()
        Snacks.picker.git_log_file()
      end, { desc = "Git Log for this file" })
      vim.keymap.set("n", "<leader>gs", function()
        Snacks.picker.git_status()
      end, { desc = "Git Status" })
    end,
  },

  -- mini.ai
  {
    defer = true,
    config = function(opts)
      MINI_AI_PARAMS = nil
      local module_opts = {
        silent = true,
        n_lines = 200,
        mappings = {
          goto_left = "[",
          goto_right = "]",
        },
      }
      module_opts.custom_textobjects = {
        -- braces
        b = { { "%b()", "%b[]", "%b{}" }, "^.().*().$" },
        -- disable quote, use string to free up quickfix navigation
        q = false,
        s = { { "%b''", '%b""', "%b``" }, "^.().*().$" },
        -- subword
        W = {
          {
            "%u[%l%d]+%f[^%l%d]",
            "%f[%S][%l%d]+%f[^%l%d]",
            "%f[%P][%l%d]+%f[^%l%d]",
            "^[%l%d]+%f[^%l%d]",
          },
          "^().*()$",
        },
        N = require("mini.extra").gen_ai_spec.number(),
      }
      for _, cfg in pairs(opts) do
        if cfg.a ~= nil and cfg.i ~= nil then
          module_opts.custom_textobjects = vim.tbl_deep_extend("force", module_opts.custom_textobjects, {
            [cfg.letter] = require("mini.ai").gen_spec.treesitter({ a = cfg.a, i = cfg.i }, {}),
          })
        end
      end
      require("mini.ai").setup(module_opts)
      -- jump keymaps (derived from opts)
      vim.keymap.set("n", ",", function()
        if MINI_AI_PARAMS then
          pcall(require("mini.ai").move_cursor, unpack(MINI_AI_PARAMS))
        end
      end, { desc = "repeat last mini.ai jump" })
      for name, cfg in pairs(opts) do
        if cfg.jump_target then
          vim.keymap.set("n", "]" .. cfg.letter, function()
            MINI_AI_PARAMS = { "left", cfg.jump_target, cfg.letter, { search_method = "next", n_times = vim.v.count1 } }
            pcall(require("mini.ai").move_cursor, unpack(MINI_AI_PARAMS))
          end, { desc = "jump to beginning of next " .. name })
          vim.keymap.set("n", "[" .. cfg.letter, function()
            MINI_AI_PARAMS =
              { "left", cfg.jump_target, cfg.letter, { search_method = "cover_or_prev", n_times = vim.v.count1 } }
            pcall(require("mini.ai").move_cursor, unpack(MINI_AI_PARAMS))
          end, { desc = "jump to beginning of current or previous " .. name })
          if cfg.letter:match("%l") then
            vim.keymap.set("n", "]" .. cfg.letter:upper(), function()
              MINI_AI_PARAMS =
                { "right", cfg.jump_target, cfg.letter, { search_method = "cover_or_next", n_times = vim.v.count1 } }
              pcall(require("mini.ai").move_cursor, unpack(MINI_AI_PARAMS))
            end, { desc = "jump to end of current or next " .. name })
            vim.keymap.set("n", "[" .. cfg.letter:upper(), function()
              MINI_AI_PARAMS =
                { "right", cfg.jump_target, cfg.letter, { search_method = "prev", n_times = vim.v.count1 } }
              pcall(require("mini.ai").move_cursor, unpack(MINI_AI_PARAMS))
            end, { desc = "jump to end of previous " .. name })
          end
        end
      end
    end,
    opts = {
      argument = { letter = "a", a = "@parameter.outer", i = "@parameter.inner", jump_target = "i" },
      brace = { letter = "b", jump_target = "a" },
      call = { letter = "c", a = "@call.outer", i = "@call.inner", jump_target = "a" },
      ["function"] = { letter = "f", a = "@function.outer", i = "@function.inner", jump_target = "a" },
      ["if"] = { letter = "i", a = "@conditional.outer", i = "@conditional.inner", jump_target = "a" },
      ["loop"] = { letter = "l", a = "@loop.outer", i = "@loop.inner", jump_target = "a" },
      string = { letter = "s", jump_target = "i" },
      type = { letter = "t", a = { "@class.outer" }, i = { "@class.inner" }, jump_target = "a" },
      subword = { letter = "W", jump_target = "a" },
    },
  },

  -- mini.bracketed
  {
    defer = true,
    config = function(opts)
      require("mini.bracketed").setup(opts)
    end,
    opts = {
      conflict = { suffix = "x" },
      diagnostic = { suffix = "d", options = { float = true } },
      jump = { suffix = "j", options = { wrap = false } },
      quickfix = { suffix = "q" },
      yank = { suffix = "y" },
      -- disabled
      buffer = { suffix = "" },
      comment = { suffix = "" },
      file = { suffix = "" },
      indent = { suffix = "" },
      location = { suffix = "" },
      oldfile = { suffix = "" },
      treesitter = { suffix = "n" },
      undo = { suffix = "" },
      window = { suffix = "" },
    },
  },

  -- mini.bufremove
  {
    defer = true,
    config = function(_)
      require("mini.bufremove").setup({})
      vim.keymap.set("n", "<leader>w", function()
        require("mini.bufremove").delete(0, false)
      end, { desc = "remove buffer" })
    end,
  },

  -- mini.clue
  {
    defer = true,
    config = function(_)
      local miniclue = require("mini.clue")
      miniclue.setup({
        window = {
          delay = 200,
          config = { width = "auto" },
        },
        triggers = {
          -- custom modes
          { mode = "n", keys = "<leader>g" },
          { mode = "x", keys = "<leader>g" },
          { mode = "n", keys = "<leader>o" },
          { mode = "x", keys = "<leader>o" },
          { mode = "n", keys = "s" },
          { mode = "x", keys = "s" },
          -- mini.bracketed
          { mode = "n", keys = "]" },
          { mode = "n", keys = "[" },
          { mode = "x", keys = "]" },
          { mode = "x", keys = "[" },
          -- builtin
          { mode = "n", keys = "<leader>" },
          { mode = "x", keys = "<leader>" },
          { mode = "n", keys = "g" },
          { mode = "x", keys = "g" },
          { mode = "n", keys = "'" },
          { mode = "n", keys = "`" },
          { mode = "n", keys = '"' },
          { mode = "x", keys = "'" },
          { mode = "x", keys = "`" },
          { mode = "x", keys = '"' },
          { mode = "i", keys = "<C-r>" },
          { mode = "c", keys = "<C-r>" },
          { mode = "n", keys = "<C-w>" },
          { mode = "n", keys = "z" },
          { mode = "x", keys = "z" },
        },
        clues = {
          miniclue.gen_clues.g(),
          { mode = "n", keys = "<leader>A", desc = "+Review" },
          miniclue.gen_clues.marks(),
          miniclue.gen_clues.registers(),
          miniclue.gen_clues.windows({ submode_resize = true }),
          miniclue.gen_clues.z(),
        },
      })

      -- Local review panes and the file panel are unlisted scratch buffers.
      -- MiniClue does not create its triggers there automatically.
      local function ensure_review_triggers(session)
        if not (session and session.pr_review and session.pr_review.local_review) or session.disposed then
          return
        end
        local panel = session.panel or {}
        for _, buf in pairs({ session.left_buf, session.right_buf, panel.nav_buf, panel.commit_buf }) do
          if vim.api.nvim_buf_is_valid(buf) and vim.api.nvim_buf_is_loaded(buf) then
            miniclue.ensure_buf_triggers(buf)
          end
        end
      end
      local group = vim.api.nvim_create_augroup("diffbandit_review_clues", { clear = true })
      vim.api.nvim_create_autocmd("User", {
        group = group,
        pattern = { "DiffBanditSessionOpen", "DiffBanditFileChanged" },
        -- DiffBandit attaches review mappings after opening the session.
        callback = vim.schedule_wrap(function(event)
          local state = package.loaded["diffbandit.state"]
          local session = state and event.data and state.sessions[event.data.tabpage]
          ensure_review_triggers(session)
        end),
      })
      local state = package.loaded["diffbandit.state"]
      for _, session in pairs(state and state.sessions or {}) do
        ensure_review_triggers(session)
      end
    end,
  },

  -- mini.diff
  {
    defer = true,
    config = function(opts)
      require("mini.diff").setup(opts)
      vim.keymap.set("n", "<leader>gg", function()
        require("mini.diff").toggle_overlay(0)
      end, { desc = "Show details" })
    end,
    opts = {
      view = {
        style = "sign",
        signs = { add = "│", change = "│", delete = "_" },
        priority = 20,
      },
      mappings = {
        apply = "ga",
        reset = "gR",
        textobject = "ig",
        goto_first = "[G",
        goto_prev = "[g",
        goto_next = "]g",
        goto_last = "]G",
      },
      options = { wrap_goto = true },
    },
  },

  -- mini.files
  {
    defer = true,
    config = function(opts)
      require("mini.files").setup(opts)
      vim.api.nvim_create_autocmd("User", {
        pattern = "MiniFilesBufferCreate",
        callback = function(args)
          local buf_id = args.data.buf_id
          vim.keymap.set("n", "<left>", MiniFiles.go_out, { buffer = buf_id })
          vim.keymap.set("n", "<right>", function()
            MiniFiles.go_in({ close_on_file = true })
          end, { buffer = buf_id })
          vim.keymap.set("n", "<s-right>", MiniFiles.go_in, { buffer = buf_id })
          vim.keymap.set("n", "<esc>", MiniFiles.close, { buffer = buf_id })
        end,
      })
      vim.keymap.set("n", "_", function()
        require("mini.files").open(vim.api.nvim_buf_get_name(0))
      end, { desc = "browse files" })
    end,
  },

  -- mini.git
  {
    defer = true,
    config = function(_)
      require("mini.git").setup({})
    end,
  },

  -- mini.hipatterns
  {
    defer = true,
    config = function(opts)
      opts.highlighters.hex_color = require("mini.hipatterns").gen_highlighter.hex_color()
      require("mini.hipatterns").setup(opts)
    end,
    opts = {
      highlighters = {
        fixme = { pattern = "%f[%w]()FIXME()%f[%W]", group = "@text.warning" },
        hack = { pattern = "%f[%w]()HACK()%f[%W]", group = "@text.danger" },
        bug = { pattern = "%f[%w]()BUG()%f[%W]", group = "@text.danger" },
        todo = { pattern = "%f[%w]()TODO()%f[%W]", group = "@text.todo" },
        note = { pattern = "%f[%w]()NOTE()%f[%W]", group = "@text.note" },
      },
    },
  },

  -- mini.icons
  {
    config = function(opts)
      require("mini.icons").setup(opts)
      MiniIcons.tweak_lsp_kind()
    end,
  },

  -- mini.indentscope
  {
    defer = true,
    config = function(opts)
      require("mini.indentscope").setup(opts)
    end,
    opts = {
      draw = {
        animation = function()
          return 0
        end,
      },
      symbol = "🞗",
      options = { try_as_border = true },
      mappings = {
        object_scope = "i<space>",
        object_scope_with_border = "a<space>",
        goto_top = "[<space>",
        goto_bottom = "]<space>",
      },
    },
  },

  -- mini.jump
  {
    defer = true,
    config = function(_)
      require("mini.jump").setup({})
    end,
  },

  -- mini.operators
  {
    defer = true,
    config = function(opts)
      local operators = require("mini.operators")
      operators.setup(opts)
      operators.make_mappings("sort", { textobject = "gs", line = "gss", selection = "gs" })
    end,
    opts = {
      replace = { prefix = "R" },
      exchange = { prefix = "X" },
      evaluate = { prefix = "g=" },
      multiply = { prefix = "gm" },
      sort = { prefix = "" },
    },
  },

  -- mini.pairs
  {
    event = "InsertEnter",
    config = function(opts)
      require("mini.pairs").setup(opts)
    end,
    opts = {
      mappings = {
        ["("] = { action = "open", pair = "()", neigh_pattern = ".[%s%)]" },
        ["["] = { action = "open", pair = "[]", neigh_pattern = ".[%s%)}%]]" },
        ["{"] = { action = "open", pair = "{}", neigh_pattern = ".[%s%)}%]]" },
        [")"] = { action = "close", pair = "()", neigh_pattern = "[^\\%s]." },
        ["]"] = { action = "close", pair = "[]", neigh_pattern = "[^\\%s]." },
        ["}"] = { action = "close", pair = "{}", neigh_pattern = "[^\\%s]." },
        ['"'] = { action = "closeopen", pair = '""', neigh_pattern = "[^%w\\][^%w]", register = { cr = false } },
        ["'"] = { action = "closeopen", pair = "''", neigh_pattern = "[^%w\\][^%w]", register = { cr = false } },
        ["`"] = { action = "closeopen", pair = "``", neigh_pattern = "[^%w\\][^%w]", register = { cr = false } },
      },
    },
  },

  -- mini.splitjoin
  {
    defer = true,
    config = function(_)
      require("mini.splitjoin").setup({
        mappings = { toggle = "" },
        split = {
          hooks_post = {
            require("mini.splitjoin").gen_hook.add_trailing_separator({
              brackets = { "%b()", "%b[]", "%b{}" },
            }),
          },
        },
        join = {
          hooks_post = {
            require("mini.splitjoin").gen_hook.del_trailing_separator({
              brackets = { "%b()", "%b[]", "%b{}" },
            }),
          },
        },
      })
      vim.keymap.set("n", "gS", function()
        require("mini.splitjoin").toggle()
      end, { desc = "split/join" })
    end,
  },

  -- mini.statusline
  {
    config = function(opts)
      require("mini.statusline").setup(opts)
    end,
    opts = {
      content = {
        active = function()
          local function inverted(group)
            local hl = vim.api.nvim_get_hl(0, { name = group })
            local name = group .. "Inverted"
            vim.api.nvim_set_hl(0, name, { fg = hl.bg, bg = "NONE", force = true })
            return name
          end
          local MiniStatusline = require("mini.statusline")
          local mode, mode_hl = MiniStatusline.section_mode({ trunc_width = 120 })
          if DEBUG_MODE ~= nil and DEBUG_MODE:active() then
            mode = "DEBUG"
            mode_hl = "Substitute"
          end
          local diagnostics = MiniStatusline.section_diagnostics({ trunc_width = 75 })
          local filename = MiniStatusline.section_filename({ trunc_width = 140 })
          local searchcount = MiniStatusline.section_searchcount({ trunc_width = 75 })
          return MiniStatusline.combine_groups({
            { hl = mode_hl, strings = { mode:upper() } },
            {
              hl = inverted(mode_hl),
              strings = {
                vim.b.minigit_summary and vim.b.minigit_summary.head_name and " " .. vim.b.minigit_summary.head_name
                  or "",
              },
            },
            MiniStatusline.combine_groups({
              {
                hl = "@diff.plus",
                strings = {
                  (vim.b.minidiff_summary and vim.b.minidiff_summary.add or 0) > 0
                    and "+" .. vim.b.minidiff_summary.add,
                },
              },
              {
                hl = "@diff.delta",
                strings = {
                  (vim.b.minidiff_summary and vim.b.minidiff_summary.change or 0) > 0
                    and "~" .. vim.b.minidiff_summary.change,
                },
              },
              {
                hl = "@diff.minus",
                strings = {
                  (vim.b.minidiff_summary and vim.b.minidiff_summary.delete or 0) > 0
                    and "-" .. vim.b.minidiff_summary.delete,
                },
              },
            }):gsub("# ", "#"),
            { hl = "DiagnosticInfo", strings = { diagnostics } },
            "%<", -- Mark general truncate point
            { hl = "StatusLine", strings = { filename } },
            "%=", -- End left alignment
            {
              hl = "StatusLine",
              strings = {
                searchcount,
                vim.bo.filetype ~= ""
                  and require("mini.icons").get("filetype", vim.bo.filetype) .. " " .. vim.bo.filetype,
              },
            },
            {
              hl = "ModeMsg",
              strings = {
                vim.fn.reg_recording() ~= "" and "recording @" .. vim.fn.reg_recording(),
              },
            },
            {
              hl = inverted(mode_hl),
              strings = { "%p%%/%L" },
            },
            { hl = mode_hl, strings = { "%l:%v" } },
          })
        end,
      },
    },
  },

  -- mini.surround
  {
    defer = true,
    config = function(opts)
      require("mini.surround").setup(opts)
    end,
    opts = {
      search_method = "cover_or_next",
      silent = true,
    },
  },

  -- mini.tabline
  {
    config = function(opts)
      require("mini.tabline").setup(opts)
    end,
    opts = {
      tabpage_section = "right",
      format = function(buf_id, label)
        local suffix = ""
        if vim.bo[buf_id].modified then
          suffix = "● "
        elseif vim.bo[buf_id].readonly then
          suffix = " "
        end
        return MiniTabline.default_format(buf_id, label) .. suffix
      end,
    },
  },

  -- render-markdown.nvim
  {
    config = function(opts)
      require("render-markdown").setup(opts)
    end,
    opts = {
      enabled = vim.env.DIFFBANDIT_STATUSFILE == nil,
      heading = {
        sign = false,
      },
      code = {
        sign = false,
      },
      anti_conceal = {
        disabled_modes = { "n" },
      },
    },
  },
}
