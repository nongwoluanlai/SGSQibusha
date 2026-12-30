// -*- coding: utf-8 -*-
// data.js —— 轻量级关卡数据加载器（优先读分关 stages/<id>.json，毫秒级启动；无分关文件时回退 playbook.json）

function findDataDir() {
    var candidates = [
        files.cwd() + '/data/',
        '/sdcard/脚本/七步杀/data/',
        '/sdcard/七步杀/data/'
    ];
    for (var i = 0; i < candidates.length; i++) {
        if (files.exists(candidates[i] + 'global_locators.json')) return candidates[i];
    }
    return candidates[0];
}

function readJson(path) {
    if (!files.exists(path)) throw new Error('缺少数据文件: ' + path);
    return JSON.parse(files.read(path));
}

function DataStore(dataDir) {
    this.dataDir = dataDir || findDataDir();
    this.uiDir = this.dataDir + 'ui/';
    this._global = null;
    this._index = null;
    this._playbook = null;
}

DataStore.prototype.globalLocators = function () {
    if (!this._global) {
        this._global = readJson(this.dataDir + 'global_locators.json');
    }
    return this._global;
};

DataStore.prototype.stageIndex = function () {
    if (!this._index) {
        var p = this.dataDir + 'stage_index.json';
        if (files.exists(p)) this._index = readJson(p);
        else this._index = {};
    }
    return this._index;
};

DataStore.prototype.loadStage = function (stageNo) {
    var splitPath = this.dataDir + 'stages/' + stageNo + '.json';
    if (files.exists(splitPath)) {
        return readJson(splitPath);
    }
    if (!this._playbook) {
        this._playbook = readJson(this.dataDir + 'playbook.json');
    }
    var list = this._playbook.stages || [];
    for (var i = 0; i < list.length; i++) {
        if (list[i].stage === stageNo) return list[i];
    }
    throw new Error('找不到第 ' + stageNo + ' 关数据');
};

DataStore.prototype.mergeLocators = function (stage) {
    var gl = this.globalLocators();
    var sl = stage.locators || {};
    var out = {};
    for (var k in gl) out[k] = gl[k];
    for (var k2 in sl) out[k2] = sl[k2];
    return out;
};

module.exports = { DataStore: DataStore, findDataDir: findDataDir };
