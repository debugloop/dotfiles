from pathlib import Path
from tempfile import TemporaryDirectory
import json
from settings import refresh
with TemporaryDirectory() as d:
    agent,shared,work = [Path(d)/name for name in ['agent','base','work']]
    for path in [agent,shared,work]:
        path.mkdir()
    target = agent/'settings.json'
    base=shared/'settings.json'
    overlay=work/'settings.json'
    base.write_text('{"theme":"system","terminal":{"a":1,"b":2},"packages":["base"]}')
    overlay.write_text('{"terminal":{"b":3},"packages":["work"]}')
    target.symlink_to(overlay)
    refresh(agent,shared,work)
    assert not target.is_symlink()
    assert json.loads(target.read_text()) == dict(theme="system",terminal=dict(a=1,b=3),packages=["work"])
    target.write_text('{}')
    refresh(agent,shared,work)
    assert target.read_text()=='{}'
    overlay.write_text('{"theme":"dark"}')
    refresh(agent,shared,work)
    assert json.loads(target.read_text())['theme']=='dark'
    refresh(agent,shared,shared)
    assert json.loads(target.read_text())==json.loads(base.read_text())
